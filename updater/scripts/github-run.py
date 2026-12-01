"""Collect one bounded chunk, persist progress, and prepare the next signed channel."""
from dataclasses import asdict
from datetime import date
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

from hltb_updater.checkpoint import read_checkpoint, write_checkpoint
from hltb_updater.client import HltbClient
from hltb_updater.database import Database, utc_now
from hltb_updater.progress import snapshot_progress
from hltb_updater.restore import restore_snapshot
from hltb_updater.schedule import checkpoint_assets, load_progress, state_release
from hltb_updater.scheduler import check_canaries, check_publication_readiness, run_update_cycle
from hltb_updater.snapshot import build_snapshot, verify_candidate


CHANNEL = Path('docs/data/v2')
PUBLIC_KEY = Path('updater/config/snapshot-public-key.json')
STATE_RELEASE = 'updater-state'
ASSET_ERRORS = (OSError, ValueError, subprocess.SubprocessError)


def previous_channel() -> tuple[Path, Path]:
    if (CHANNEL / 'stable.json').is_file():
        return CHANNEL, PUBLIC_KEY
    return Path('docs/data'), Path('updater/config/legacy-snapshot-public-key.json')


def sha256(path: Path) -> str:
    with path.open('rb') as stream:
        return f'sha256:{hashlib.file_digest(stream, "sha256").hexdigest()}'


def read_asset(repository: str, asset: dict, work: Path, database: Path, expected_digest: str | None = None) -> None:
    archive = work / f"uploaded-{asset['id']}.gz"
    with archive.open('wb') as stream:
        subprocess.run(['gh', 'api', f"repos/{repository}/releases/assets/{asset['id']}",
                        '--header', 'Accept: application/octet-stream'], stdout=stream, check=True, timeout=120)
    digest = sha256(archive)
    if (archive.stat().st_size != asset['size'] or
            (asset.get('digest') and digest != asset['digest']) or
            (expected_digest is not None and digest != expected_digest)):
        raise ValueError(f"Checkpoint bytes do not match {asset['name']}")
    read_checkpoint(archive, database)


def restore_checkpoint(repository: str, assets: list[dict], work: Path, database: Path) -> dict:
    for asset in assets:
        try:
            read_asset(repository, asset, work, database)
        except ASSET_ERRORS as error:
            print(f"::warning::Could not restore {asset['name']}: {error}", flush=True)
        else:
            return asset
    raise RuntimeError('No verified checkpoint in the existing updater-state release; refusing to reset state')


def save_checkpoint(repository: str, release: dict | None, assets: list[dict], previous: dict | None,
                    checkpoint: Path, started: str, published_checkpoint: str | None = None) -> None:
    attachment = f'{checkpoint}#collection-started-at={started}'
    if release is None:
        command = ['create', STATE_RELEASE, '-R', repository, '--target', 'main', '--prerelease',
                   '--title', 'Updater working state', '--notes',
                   'Resumable SQLite state. Contains game data and collection status; no keys or raw pages.']
    else:
        command = ['upload', STATE_RELEASE, '-R', repository]
    subprocess.run(['gh', 'release', *command, attachment], check=True, timeout=120)

    expected_digest = sha256(checkpoint)
    for attempt in range(5):
        try:
            published = state_release(repository)
            uploaded = next((asset for asset in checkpoint_assets(published['assets'] if published else [])
                             if asset['name'] == checkpoint.name), None)
            if uploaded is None:
                raise ValueError('Uploaded checkpoint is not yet available')
            read_asset(repository, uploaded, checkpoint.parent, checkpoint.parent / 'verified.sqlite', expected_digest)
        except (*ASSET_ERRORS, RuntimeError) as error:
            if attempt == 4:
                raise RuntimeError(f'Could not verify uploaded checkpoint {checkpoint.name}') from error
            time.sleep(2)
        else:
            break

    # Keep the new upload, its verified predecessor and the last published checkpoint.
    # A newer asset that could not be downloaded may contain progress worth retaining.
    if previous is not None:
        for asset in assets[assets.index(previous) + 1:]:
            if asset['name'] == published_checkpoint:
                continue
            try:
                subprocess.run(['gh', 'api', '--method', 'DELETE',
                                f"repos/{repository}/releases/assets/{asset['id']}"], check=True, timeout=30)
            except subprocess.SubprocessError as error:
                print(f"::warning::Could not prune {asset['name']}: {error}", flush=True)


def collect(database: Database) -> None:
    repository = os.environ['GITHUB_REPOSITORY']
    refresh_through = os.environ.get('REFRESH_THROUGH')
    refresh_cutoff = date.fromisoformat(refresh_through) if refresh_through else None
    max_refresh = min(5000, max(0, int(os.environ.get('MAX_REFRESH', '5000'))))
    max_seconds = min(5400, max(1, int(os.environ.get('MAX_SECONDS', '5400'))))
    release = state_release(repository)
    assets = checkpoint_assets(release['assets']) if release is not None else []
    published_checkpoint = (load_progress() or {}).get('checkpoint')
    previous = None
    filename = f"state-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}.sqlite.gz"
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        if release is not None:
            previous = restore_checkpoint(repository, assets, work, database.path)
            database.initialize()
        else:
            database.initialize()
            print(f'Recovered {restore_snapshot(database, *previous_channel())} distributed records', flush=True)

        started = utc_now().isoformat()
        try:
            if refresh_cutoff is not None:
                queued = database.queue_refresh_through(refresh_cutoff, utc_now().date())
                print(f'Queued {queued} games last successfully checked through {refresh_cutoff}', flush=True)
            canaries = json.loads(Path('updater/config/canaries.json').read_text())['games']
            with HltbClient() as client:
                records = check_canaries(client, canaries, database=database)
                for record in records:
                    database.upsert(record, utc_now())
                mode, cutoff, stats = run_update_cycle(
                    database, client,
                    max_tail=int(os.environ.get('MAX_TAIL', '100')),
                    max_refresh=max_refresh,
                    catch_up_limit=5000,
                    max_seconds=max_seconds,
                )
            print(json.dumps({'mode': mode, 'cutoff': str(cutoff), **asdict(stats)}), flush=True)
        finally:
            # Keep resumable work through rate limits or parser failures.
            checkpoint = work / filename
            write_checkpoint(database.path, checkpoint)
            save_checkpoint(repository, release, assets, previous, checkpoint, started, published_checkpoint)

    if not stats.found:
        if stats.errors:
            raise RuntimeError('Collection reported errors and no successful refreshes')
        print('Collection had no successful refreshes. The verified checkpoint is saved.', flush=True)
        return
    check_publication_readiness(database)
    if output := os.environ.get('GITHUB_OUTPUT'):
        with Path(output).open('a', encoding='utf-8') as stream:
            stream.write(f'checkpoint={filename}\n')
            stream.write(f'continue_backlog={str(max_refresh > 0).lower()}\n')


def version_parts(version: str) -> tuple[int, ...]:
    return tuple(map(int, version.split('.')))


def snapshot_versions(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted((entry for entry in root.iterdir() if entry.is_dir() and not entry.is_symlink()
                   and re.fullmatch(r'\d{4}\.\d{2}\.\d{2}\.\d+', entry.name)),
                  key=lambda entry: version_parts(entry.name), reverse=True)


def next_snapshot_version(today: date, suffix: int, existing: list[str]) -> str:
    day = (today.year, today.month, today.day)
    if existing:
        newest = max(map(version_parts, existing))
        if newest[:3] > day:
            raise ValueError('Cannot publish before the channel version date')
        if newest[:3] == day:
            suffix = max(suffix, newest[3] + 1)
    return today.strftime('%Y.%m.%d.') + str(suffix)


def prune_snapshot_versions(root: Path, active: str) -> None:
    versions = snapshot_versions(root)
    if not any(path.name == active for path in versions):
        raise ValueError('Cannot prune snapshots without the active version')
    inactive = [path for path in versions if path.name != active]
    for path in inactive[2:]:
        shutil.rmtree(path)


def prepare(database: Database) -> None:
    previous, previous_key = previous_channel()
    verify_candidate(previous, previous_key)
    pointer = json.loads((previous / 'stable.json').read_bytes())
    versions = CHANNEL / 'versions'
    current_versions = [path.name for path in snapshot_versions(versions)]
    current_versions.append(pointer['snapshotVersion'])
    suffix = int(os.environ['GITHUB_RUN_NUMBER']) * 100 + int(os.environ['GITHUB_RUN_ATTEMPT'])
    version = next_snapshot_version(utc_now().date(), suffix, current_versions)
    with tempfile.TemporaryDirectory() as temporary:
        signing_key = Path(temporary) / 'signing-key.pem'
        signing_key.touch(mode=0o600)
        signing_key.write_bytes(base64.b64decode(os.environ['SNAPSHOT_SIGNING_KEY']))
        build_snapshot(database, CHANNEL, version, signing_key, 'updater/config/overrides.json',
                       previous / pointer['manifestPath'])
    manifest = verify_candidate(CHANNEL, PUBLIC_KEY)
    prune_snapshot_versions(versions, version)
    progress = snapshot_progress(database, os.environ['UPDATE_CHECKPOINT'], utc_now())
    Path('updater/progress.json').write_text(json.dumps(progress, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'publishedCandidate': version, 'sourceUpdatedAt': manifest['sourceUpdatedAt'],
                      'entries': manifest['entryCount']}), flush=True)


if __name__ == '__main__':
    database = Database(os.environ.get('UPDATE_DATABASE', 'updater/.tmp/state.sqlite'))
    if sys.argv[1:] == ['prepare']:
        prepare(database)
    elif not sys.argv[1:]:
        collect(database)
    else:
        raise SystemExit('Usage: github-run.py [prepare]')

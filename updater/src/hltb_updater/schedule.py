"""Cheap retryable schedule gate; skipped checks never reset collection age."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess


def checkpoint_assets(assets: list[dict]) -> list[dict]:
    return sorted((asset for asset in assets
                   if re.fullmatch(r'state-\d+-\d+\.sqlite\.gz', asset['name'])
                   and asset.get('state') == 'uploaded'
                   and type(asset.get('size')) is int and asset['size'] > 0),
                  key=lambda asset: (asset['created_at'], asset['id']), reverse=True)


def checkpoint_started(asset: dict) -> str:
    label = asset.get('label') or ''
    prefix = 'collection-started-at='
    return label.removeprefix(prefix) if label.startswith(prefix) else asset['created_at']


def state_release(repository: str) -> dict | None:
    release = subprocess.run(['gh', 'api', f'repos/{repository}/releases/tags/updater-state'],
                             capture_output=True, text=True, timeout=30)
    if not release.returncode:
        return json.loads(release.stdout)
    if '(HTTP 404)' not in release.stderr:
        raise RuntimeError(release.stderr)
    return None


def load_progress() -> dict | None:
    path = Path('updater/progress.json')
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else None


def backlog_pending(progress: dict | None, checkpoint: str) -> bool:
    if progress is None:
        return False
    if progress.get('schema') != 1:
        raise ValueError('Unsupported progress schema')
    if progress.get('checkpoint') != checkpoint:
        return False
    count = progress.get('dueCount')
    if not isinstance(count, int) or isinstance(count, bool) or count < 0:
        raise ValueError('Invalid pending-record count')
    return count > 0


def collection_due(last_started: str | None, now: datetime, force: bool = False, backlog: bool = False) -> bool:
    if force or last_started is None:
        return True
    started = datetime.fromisoformat(last_started.replace('Z', '+00:00'))
    if started.tzinfo is None or started > now:
        raise ValueError('Invalid last collection timestamp')
    return backlog or now - started >= timedelta(hours=6)


def main() -> None:
    force = os.environ.get('FORCE_COLLECTION') == 'true'
    last_started = None
    backlog = False
    if not force:
        release = state_release(os.environ['GITHUB_REPOSITORY'])
        if release is not None:
            assets = checkpoint_assets(release['assets'])
            if not assets:
                raise ValueError('Existing state release has no checkpoint; refusing to reset schedule')
            latest = assets[0]
            backlog = backlog_pending(load_progress(), latest['name'])
            last_started = checkpoint_started(latest)
    due = collection_due(last_started, datetime.now(timezone.utc), force, backlog)
    message = f'Collect: {due}; forced: {force}; published backlog: {backlog}; checkpoint time: {last_started}'
    print(message)
    if output := os.environ.get('GITHUB_OUTPUT'):
        with Path(output).open('a', encoding='utf-8') as stream:
            stream.write(f'collect={str(due).lower()}\n')
    if summary := os.environ.get('GITHUB_STEP_SUMMARY'):
        with Path(summary).open('a', encoding='utf-8') as stream:
            stream.write(f'### Collection schedule check\n\n{message}\n')


if __name__ == '__main__':
    main()

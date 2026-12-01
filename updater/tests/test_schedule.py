from datetime import date, datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import io
import json
import subprocess

from hltb_updater.schedule import backlog_pending, collection_due, main


def workflow_runner():
    script = Path(__file__).resolve().parents[1] / 'scripts/github-run.py'
    spec = spec_from_file_location('workflow_runner', script)
    runner = module_from_spec(spec)
    spec.loader.exec_module(runner)
    return runner


class ScheduleTests(unittest.TestCase):
    def test_published_pending_work_continues_without_waiting_six_hours(self):
        self.assertTrue(collection_due('2026-11-22T02:00:00Z', datetime(2026, 11, 22, 4, tzinfo=timezone.utc), backlog=True))

    def test_only_the_current_checkpoint_can_enable_acceleration(self):
        self.assertTrue(backlog_pending({'schema': 1, 'checkpoint': 'state-123-1.sqlite.gz', 'dueCount': 14}, 'state-123-1.sqlite.gz'))
        self.assertFalse(backlog_pending({'schema': 1, 'checkpoint': 'state-122-1.sqlite.gz', 'dueCount': 14}, 'state-123-1.sqlite.gz'))
        self.assertFalse(backlog_pending(None, 'state-123-1.sqlite.gz'))

    def test_drained_queue_returns_to_regular_interval(self):
        self.assertFalse(backlog_pending({'schema': 1, 'checkpoint': 'state-123-1.sqlite.gz', 'dueCount': 0}, 'state-123-1.sqlite.gz'))
        self.assertFalse(collection_due('2026-11-22T02:00:00Z', datetime(2026, 11, 22, 4, tzinfo=timezone.utc), backlog=False))

    def test_corrupt_pending_count_fails_closed(self):
        for count in [-1, True, '14', None]:
            with self.assertRaises(ValueError):
                backlog_pending({'schema': 1, 'checkpoint': 'state-123-1.sqlite.gz', 'dueCount': count}, 'state-123-1.sqlite.gz')

    def test_missing_checkpoint_is_due(self):
        self.assertTrue(collection_due(None, datetime(2026, 11, 18, tzinfo=timezone.utc)))

    def test_recent_actual_collection_skips_redundant_tick(self):
        self.assertFalse(collection_due('2026-11-17T20:53:20Z', datetime(2026, 11, 18, 1, 17, tzinfo=timezone.utc)))

    def test_six_hour_boundary_and_later_retry_are_due(self):
        for hour, minute in [(2, 53), (3, 37), (9, 37)]:
            self.assertTrue(collection_due('2026-11-17T20:53:00Z', datetime(2026, 11, 18, hour, minute, tzinfo=timezone.utc)))

    def test_explicit_manual_override_runs_early(self):
        self.assertTrue(collection_due('2026-11-18T01:00:00Z', datetime(2026, 11, 18, 1, 17, tzinfo=timezone.utc), force=True))

    def test_invalid_or_future_state_does_not_silently_restart(self):
        for value in ['invalid', '2026-11-18T10:00:00Z', '2026-11-17T20:00:00']:
            with self.assertRaises(ValueError):
                collection_due(value, datetime(2026, 11, 18, tzinfo=timezone.utc))

    def test_gate_uses_durable_checkpoint_upload_time_without_actions_history(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 11, 18, 3, tzinfo=timezone.utc)

        release = subprocess.CompletedProcess([], 0, json.dumps({'assets': [{
            'name': 'state-123-1.sqlite.gz', 'id': 1, 'created_at': '2026-11-17T20:30:00Z',
            'state': 'uploaded', 'size': 100,
        }]}), '')

        output = io.StringIO()
        with patch.dict('os.environ', {'GITHUB_REPOSITORY': 'owner/repo'}, clear=True), \
                patch('hltb_updater.schedule.datetime', Clock), \
                patch('hltb_updater.schedule.subprocess.run', return_value=release), \
                patch('hltb_updater.schedule.subprocess.check_output', side_effect=AssertionError('Actions history is unavailable')), \
                patch('sys.stdout', output):
            main()
        self.assertIn('Collect: True', output.getvalue())

    def test_ignores_empty_and_incomplete_newer_assets(self):
        from hltb_updater.schedule import checkpoint_assets

        eligible = {'name': 'state-123-1.sqlite.gz', 'id': 1, 'state': 'uploaded', 'size': 100,
                    'created_at': '2026-11-17T21:30:00Z'}
        empty = dict(eligible, name='state-124-1.sqlite.gz', id=2, size=0)
        incomplete = dict(eligible, name='state-125-1.sqlite.gz', id=3, state='starter')
        self.assertEqual(checkpoint_assets([empty, eligible, incomplete]), [eligible])

    def test_checkpoint_retains_collection_start_even_before_publication(self):
        from hltb_updater.schedule import checkpoint_started

        asset = {'name': 'state-123-1.sqlite.gz', 'created_at': '2026-11-17T21:30:00Z'}
        started = '2026-11-17T20:30:00Z'
        self.assertEqual(checkpoint_started(dict(asset, label=f'collection-started-at={started}')), started)
        self.assertEqual(checkpoint_started(asset), asset['created_at'])

    def test_old_rerun_allocates_above_active_and_every_retained_version(self):
        runner = workflow_runner()
        today = date(2026, 12, 1)
        self.assertEqual(runner.next_snapshot_version(today, 1002, ['2026.12.01.1101', '2026.12.01.1102']),
                         '2026.12.01.1103')
        self.assertEqual(runner.next_snapshot_version(today, 1002, ['2026.11.30.9999']), '2026.12.01.1002')

    def test_pruning_keeps_active_even_when_higher_obsolete_versions_exist(self):
        runner = workflow_runner()
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            active = '2026.12.01.2'
            for version in [active, '2026.12.01.9', '2026.12.01.12', '2026.12.01.110']:
                (root / version).mkdir()
            runner.prune_snapshot_versions(root, active)
            self.assertEqual({entry.name for entry in root.iterdir()}, {active, '2026.12.01.12', '2026.12.01.110'})

    def test_restore_falls_back_when_latest_uploaded_checkpoint_fails_validation(self):
        runner = workflow_runner()
        newest, prior = [{'name': f'state-{run}-1.sqlite.gz'} for run in (3, 2)]
        with patch.object(runner, 'read_asset', side_effect=[ValueError('bad database'), None]) as read:
            self.assertEqual(runner.restore_checkpoint('owner/repo', [newest, prior], Path('work'), Path('db')), prior)
        self.assertEqual([call.args[1] for call in read.call_args_list], [newest, prior])

    def test_failed_upload_verification_cannot_prune_last_known_good(self):
        runner = workflow_runner()
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            filename = 'state-3-1.sqlite.gz'
            checkpoint = work / filename
            checkpoint.write_bytes(b'correct local bytes')
            old = {'name': 'state-2-1.sqlite.gz', 'id': 2}
            new = {'name': filename, 'id': 3, 'created_at': '2026-11-18T02:30:00Z', 'state': 'uploaded', 'size': 19}
            with patch.object(runner, 'state_release', return_value={'assets': [new]}), \
                    patch.object(runner, 'read_asset', side_effect=ValueError('corrupt upload')), \
                    patch.object(runner.time, 'sleep'), \
                    patch.object(runner.subprocess, 'run') as command:
                with self.assertRaisesRegex(RuntimeError, 'Could not verify uploaded checkpoint'):
                    runner.save_checkpoint('owner/repo', {'assets': [old]}, [old], old, checkpoint, '2026-11-18T01:30:00Z')
                self.assertEqual(len(command.call_args_list), 1)
                self.assertIn('upload', command.call_args.args[0])

    def test_verified_upload_keeps_restored_and_last_published_checkpoints(self):
        runner = workflow_runner()
        with tempfile.TemporaryDirectory() as directory:
            newest, restored, published, obsolete = [{'name': f'state-{run}-1.sqlite.gz', 'id': run}
                                                     for run in (5, 4, 3, 2)]
            checkpoint = Path(directory) / 'state-6-1.sqlite.gz'
            checkpoint.write_bytes(b'correct local bytes')
            upload = {'name': checkpoint.name, 'id': 6, 'created_at': '2026-11-18T02:30:00Z',
                      'state': 'uploaded', 'size': checkpoint.stat().st_size}
            existing = {'assets': [newest, restored, published, obsolete]}
            with patch.object(runner, 'state_release', return_value={'assets': [upload]}), \
                    patch.object(runner, 'read_asset') as verify, patch.object(runner.subprocess, 'run') as command:
                runner.save_checkpoint('owner/repo', existing, existing['assets'], restored, checkpoint,
                                       '2026-11-18T01:30:00Z', published['name'])
            self.assertEqual(verify.call_args.args[-1], runner.sha256(checkpoint))
            self.assertEqual(len(command.call_args_list), 2)
            self.assertIn('repos/owner/repo/releases/assets/2', command.call_args.args[0])

    def test_collection_without_refreshes_saves_checkpoint_without_publishing(self):
        from hltb_updater.scheduler import UpdateStats

        runner = workflow_runner()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'output'
            database = Mock(path=Path(directory) / 'state.sqlite')
            env = {'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_RUN_ID': '3', 'GITHUB_RUN_ATTEMPT': '1',
                   'GITHUB_OUTPUT': str(output), 'MAX_REFRESH': '0'}
            for errors in [0, 2]:
                with self.subTest(errors=errors), patch.dict('os.environ', env, clear=True), \
                        patch.object(runner, 'state_release', return_value=None), \
                        patch.object(runner, 'restore_snapshot', return_value=1), \
                        patch.object(runner, 'HltbClient'), patch.object(runner, 'check_canaries', return_value=[]), \
                        patch.object(runner, 'run_update_cycle', return_value=('regular', None, UpdateStats(errors=errors))), \
                        patch.object(runner, 'write_checkpoint') as write, patch.object(runner, 'save_checkpoint') as save, \
                        patch.object(runner, 'check_publication_readiness') as ready:
                    if errors:
                        with self.assertRaisesRegex(RuntimeError, 'no successful refreshes'):
                            runner.collect(database)
                    else:
                        runner.collect(database)
                    write.assert_called_once()
                    save.assert_called_once()
                    ready.assert_not_called()
                    self.assertFalse(output.exists())

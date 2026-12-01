from contextlib import closing
from datetime import datetime, timezone
import gzip
import sqlite3

import pytest

from hltb_updater.backup import create_backup
from hltb_updater.checkpoint import read_checkpoint, write_checkpoint
from hltb_updater.database import Database
from hltb_updater.model import GameRecord


def test_checkpoint_includes_committed_wal_data(tmp_path):
    database = Database(tmp_path / 'source.sqlite')
    database.initialize()
    with database.connect() as connection:
        database.upsert(GameRecord(42, 'Game', 12, None, None, 100, None), datetime.now(timezone.utc))
        connection.execute("INSERT INTO metadata VALUES('frontier', '42')")
        connection.commit()
        assert database.path.with_suffix('.sqlite-wal').stat().st_size > 0
        write_checkpoint(database.path, tmp_path / 'state.sqlite.gz')
    assert database.get_metadata('frontier') == '42'
    restored = Database(tmp_path / 'restored.sqlite')
    read_checkpoint(tmp_path / 'state.sqlite.gz', restored.path)
    assert restored.max_id() == 42
    assert restored.get_metadata('frontier') == '42'


@pytest.mark.parametrize('content', [b'', b'not a database'])
def test_corrupt_checkpoint_cannot_replace_existing_database(tmp_path, content):
    compressed = tmp_path / 'corrupt.gz'
    compressed.write_bytes(gzip.compress(content))
    database = tmp_path / 'existing.sqlite'
    database.write_bytes(b'keep existing state')
    with pytest.raises(ValueError):
        read_checkpoint(compressed, database)
    assert database.read_bytes() == b'keep existing state'


@pytest.mark.parametrize('missing_table', [None, 'metadata'])
def test_checkpoint_rejects_empty_or_incomplete_state(tmp_path, missing_table):
    source = Database(tmp_path / 'source.sqlite')
    source.initialize()
    if missing_table:
        source.upsert(GameRecord(42, 'Game', 12, None, None, 100, None), datetime.now(timezone.utc))
        with source.connect() as connection:
            connection.execute(f'DROP TABLE {missing_table}')
    checkpoint = tmp_path / 'state.sqlite.gz'
    checkpoint.write_bytes(gzip.compress(source.path.read_bytes()))
    destination = tmp_path / 'restored.sqlite'
    with pytest.raises(ValueError):
        read_checkpoint(checkpoint, destination)
    assert not destination.exists()
    before = checkpoint.read_bytes()
    with pytest.raises(ValueError):
        write_checkpoint(source.path, checkpoint)
    assert checkpoint.read_bytes() == before


def test_reads_a_checkpoint_eligible_for_last_success_migration(tmp_path):
    source = Database(tmp_path / 'source.sqlite')
    source.initialize()
    checked = datetime(2026, 8, 10, tzinfo=timezone.utc)
    source.upsert(GameRecord(42, 'Game', 12, None, None, 100, None), checked)
    with source.connect() as connection:
        connection.execute('ALTER TABLE games DROP COLUMN last_success_at')
    checkpoint = tmp_path / 'state.sqlite.gz'
    write_checkpoint(source.path, checkpoint)
    restored = Database(tmp_path / 'restored.sqlite')
    read_checkpoint(checkpoint, restored.path)
    restored.initialize()
    assert restored.records()[0]['last_success_at'] == '2026-08-10'


def test_local_backup_closes_sqlite_handles_before_cleaning_up(tmp_path):
    database = Database(tmp_path / 'games.sqlite')
    database.initialize()
    database.upsert(GameRecord(42, 'Game', 12, None, None, 100, None), datetime.now(timezone.utc))
    output = create_backup(database.path, tmp_path)
    restored = tmp_path / 'restored.sqlite'
    restored.write_bytes(gzip.decompress(output.read_bytes()))
    with closing(sqlite3.connect(restored)) as connection:
        assert connection.execute('SELECT hltb_id FROM games').fetchall() == [(42,)]
    assert not list(tmp_path.glob('.hltb-backup-*'))

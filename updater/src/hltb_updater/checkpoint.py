from __future__ import annotations

import gzip
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
import tempfile
from zlib import error as ZlibError

from .database import SCHEMA


def _validate_database(path: Path) -> None:
    with path.open('rb') as stream:
        if stream.read(16) != b'SQLite format 3\0':
            raise ValueError('Checkpoint is not a SQLite database')
    try:
        with (
            closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro&immutable=1', uri=True)) as connection,
            closing(sqlite3.connect(':memory:')) as template,
        ):
            if connection.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise ValueError('SQLite checkpoint failed quick_check')
            template.executescript(SCHEMA)
            table_query = "SELECT name FROM sqlite_schema WHERE type='table'"
            tables = set(connection.execute(table_query))
            column_query = 'SELECT name, upper(type), pk FROM pragma_table_info(?)'
            for table, in template.execute(table_query):
                expected = set(template.execute(column_query, (table,)))
                actual = set(connection.execute(column_query, (table,)))
                if table == 'games' and 'last_success_at' not in {name for name, _, _ in actual}:
                    # Database.initialize migrates this legacy column using the stored check dates.
                    expected.remove(('last_success_at', 'TEXT', 0))
                if (table,) not in tables or not expected <= actual:
                    raise ValueError(f'Checkpoint has an incomplete {table} table')
            game = connection.execute(
                "SELECT 1 FROM games WHERE hltb_id > 0 AND typeof(title)='text' AND length(trim(title)) > 0 LIMIT 1"
            ).fetchone()
            if game is None:
                raise ValueError('Checkpoint contains no game records')
    except sqlite3.DatabaseError as error:
        raise ValueError('Invalid SQLite checkpoint') from error


def write_checkpoint(database_path: Path, output_path: Path) -> None:
    with tempfile.TemporaryDirectory(dir=output_path.parent) as temporary:
        work = Path(temporary)
        snapshot = work / 'state.sqlite'
        with (
            closing(sqlite3.connect(database_path.resolve().as_uri() + '?mode=ro', uri=True)) as source,
            closing(sqlite3.connect(snapshot)) as target,
        ):
            source.backup(target)
        _validate_database(snapshot)
        compressed = work / output_path.name
        with snapshot.open('rb') as source, gzip.open(compressed, 'wb') as target:
            shutil.copyfileobj(source, target)
        compressed.replace(output_path)


def read_checkpoint(compressed_path: Path, database_path: Path) -> None:
    database_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=database_path.parent) as temporary:
        restored = Path(temporary) / 'state.sqlite'
        try:
            with gzip.open(compressed_path, 'rb') as source, restored.open('wb') as target:
                shutil.copyfileobj(source, target)
        except (gzip.BadGzipFile, EOFError, ZlibError) as error:
            raise ValueError('Invalid gzip checkpoint') from error
        _validate_database(restored)
        restored.replace(database_path)

from contextlib import closing
import sqlite3

import pytest

from scripts.sqlite_backup import backup, restore, verify


def _create_database(path, value):
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE sample (value TEXT NOT NULL)")
        connection.execute("INSERT INTO sample VALUES (?)", (value,))
        connection.commit()


def _read_value(path):
    with closing(sqlite3.connect(path)) as connection:
        return connection.execute("SELECT value FROM sample").fetchone()[0]


def test_backup_captures_committed_wal_data_and_is_integrity_checked(tmp_path):
    source = tmp_path / "live.db"
    destination = tmp_path / "backup.db"
    _create_database(source, "committed")

    backup(source, destination)

    verify(destination)
    assert _read_value(destination) == "committed"


def test_restore_replaces_database_from_verified_snapshot(tmp_path):
    source = tmp_path / "backup.db"
    destination = tmp_path / "live.db"
    _create_database(source, "restored")
    _create_database(destination, "old")
    (tmp_path / "live.db-wal").write_bytes(b"stale WAL")
    (tmp_path / "live.db-shm").write_bytes(b"stale shared memory")

    restore(source, destination)

    assert _read_value(destination) == "restored"
    assert not (tmp_path / "live.db-wal").exists()
    assert not (tmp_path / "live.db-shm").exists()


def test_restore_rejects_corrupt_snapshot_without_changing_destination(tmp_path):
    source = tmp_path / "corrupt.db"
    destination = tmp_path / "live.db"
    source.write_bytes(b"not a SQLite database")
    _create_database(destination, "keep")

    with pytest.raises(sqlite3.DatabaseError):
        restore(source, destination)

    assert _read_value(destination) == "keep"

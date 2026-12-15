#!/usr/bin/env python3
"""Create, verify, and restore consistent SQLite database snapshots."""

from __future__ import annotations

import argparse
from contextlib import closing
import os
import sqlite3
import sys
import tempfile
from pathlib import Path


def _connect_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError(f"SQLite database not found: {path}")
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=30)


def _check_integrity(connection: sqlite3.Connection) -> None:
    result = connection.execute("PRAGMA integrity_check").fetchone()
    if result is None or result[0] != "ok":
        detail = result[0] if result else "no integrity result"
        raise sqlite3.DatabaseError(f"SQLite integrity check failed: {detail}")


def _atomic_backup(
    source: Path,
    destination: Path,
    *,
    clear_destination_sidecars: bool = False,
) -> None:
    source = source.resolve()
    destination = destination.resolve()
    if source == destination:
        raise ValueError("Source and destination must be different files")

    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(
        prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent
    )
    os.close(fd)
    temporary = Path(temporary_name)
    source_connection = None
    destination_connection = None
    try:
        source_connection = _connect_readonly(source)
        destination_connection = sqlite3.connect(temporary, timeout=30)
        source_connection.backup(destination_connection, pages=256, sleep=0.1)
        _check_integrity(destination_connection)
        destination_connection.close()
        destination_connection = None
        if clear_destination_sidecars:
            for suffix in ("-wal", "-shm", "-journal"):
                destination.with_name(destination.name + suffix).unlink(
                    missing_ok=True
                )
        os.replace(temporary, destination)
    finally:
        if destination_connection is not None:
            destination_connection.close()
        if source_connection is not None:
            source_connection.close()
        temporary.unlink(missing_ok=True)


def backup(source: Path, destination: Path) -> None:
    _atomic_backup(source, destination)


def verify(database: Path) -> None:
    with closing(_connect_readonly(database)) as connection:
        _check_integrity(connection)


def restore(source: Path, destination: Path) -> None:
    verify(source)
    _atomic_backup(source, destination, clear_destination_sidecars=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    for command in ("backup", "verify", "restore"):
        subparser = subparsers.add_parser(command)
        subparser.add_argument("source", type=Path)
        if command != "verify":
            subparser.add_argument("destination", type=Path)

    args = parser.parse_args(argv)
    try:
        if args.command == "backup":
            backup(args.source, args.destination)
        elif args.command == "verify":
            verify(args.source)
        else:
            restore(args.source, args.destination)
    except (OSError, sqlite3.Error, ValueError) as exc:
        print(f"SQLite {args.command} failed: {exc}", file=sys.stderr)
        return 1
    print(f"SQLite {args.command} succeeded")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Dump, verify, and restore a PostgreSQL database using PostgreSQL client tools."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, unquote, urlsplit


def _connection_settings(url: str) -> dict[str, str]:
    try:
        parsed = urlsplit(url)
        hostname = parsed.hostname
        database = unquote(parsed.path.lstrip("/"))
        port = parsed.port or 5432
        username = unquote(parsed.username or "")
        password = unquote(parsed.password or "")
    except ValueError as exc:
        raise ValueError("CVIS_DATABASE_URL is invalid") from exc

    if parsed.scheme not in {"postgres", "postgresql", "postgresql+asyncpg"}:
        raise ValueError("CVIS_DATABASE_URL must be a PostgreSQL URL")
    if not hostname or not database:
        raise ValueError("CVIS_DATABASE_URL must specify a host and database")
    if any(
        "\n" in value or "\r" in value
        for value in (hostname, database, username, password)
    ):
        raise ValueError("CVIS_DATABASE_URL contains invalid line breaks")

    query = parse_qs(parsed.query)
    sslmode = query.get("sslmode", query.get("ssl", ["require"]))[0]
    allowed_ssl_modes = {
        "disable", "allow", "prefer", "require", "verify-ca", "verify-full"
    }
    if sslmode not in allowed_ssl_modes:
        raise ValueError("CVIS_DATABASE_URL has an unsupported PostgreSQL SSL mode")

    settings = {
        "PGHOST": hostname,
        "PGPORT": str(port),
        "PGDATABASE": database,
        "PGSSLMODE": sslmode,
    }
    if username:
        settings["PGUSER"] = username
    for query_name, env_name in (
        ("sslrootcert", "PGSSLROOTCERT"),
        ("sslcert", "PGSSLCERT"),
        ("sslkey", "PGSSLKEY"),
    ):
        if query_name in query:
            settings[env_name] = query[query_name][0]
    if password:
        settings["_PGPASSWORD_VALUE"] = password
    return settings


def _escape_pgpass(value: str) -> str:
    return value.replace("\\", "\\\\").replace(":", "\\:")


@contextmanager
def _postgres_environment(url: str):
    settings = _connection_settings(url)
    password = settings.pop("_PGPASSWORD_VALUE", None)
    environment = os.environ.copy()
    for name in (
        "PGHOST",
        "PGHOSTADDR",
        "PGPORT",
        "PGDATABASE",
        "PGUSER",
        "PGSSLMODE",
        "PGSERVICE",
        "PGSERVICEFILE",
        "PGPASSFILE",
        "PGPASSWORD",
        "PGSSLROOTCERT",
        "PGSSLCERT",
        "PGSSLKEY",
    ):
        environment.pop(name, None)
    environment.update(settings)
    passfile = None
    try:
        if password:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", delete=False
            ) as file:
                passfile = Path(file.name)
                file.write(
                    ":".join(
                        _escape_pgpass(part)
                        for part in (
                            settings["PGHOST"],
                            settings["PGPORT"],
                            settings["PGDATABASE"],
                            settings.get("PGUSER", "*"),
                            password,
                        )
                    )
                    + "\n"
                )
            passfile.chmod(0o600)
            environment["PGPASSFILE"] = str(passfile)
        yield environment
    finally:
        if passfile is not None:
            passfile.unlink(missing_ok=True)


def _run_client(tool: str, arguments: list[str], environment: dict[str, str]) -> None:
    executable = shutil.which(tool)
    if not executable:
        raise FileNotFoundError(
            f"{tool} is required; install the PostgreSQL client tools matching the server major version"
        )
    result = subprocess.run(
        [executable, *arguments],
        env=environment,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if result.returncode:
        detail = result.stderr.strip()
        raise RuntimeError(
            f"{tool} failed with exit code {result.returncode}"
            + (f": {detail}" if detail else "")
        )


def backup(destination: Path, url: str) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with _postgres_environment(url) as environment:
        _run_client(
            "pg_dump",
            [
                "--no-password",
                "--format=custom",
                "--no-owner",
                "--no-acl",
                f"--file={destination}",
            ],
            environment,
        )
    if not destination.is_file() or destination.stat().st_size == 0:
        raise RuntimeError("pg_dump did not produce a non-empty backup")
    verify(destination)


def verify(archive: Path) -> None:
    if not archive.is_file() or archive.stat().st_size == 0:
        raise FileNotFoundError(f"PostgreSQL backup not found or empty: {archive}")
    _run_client(
        "pg_restore",
        ["--exit-on-error", f"--file={os.devnull}", str(archive)],
        os.environ.copy(),
    )


def restore(archive: Path, url: str) -> None:
    verify(archive)
    with _postgres_environment(url) as environment:
        _run_client(
            "pg_restore",
            [
                "--no-password",
                "--clean",
                "--if-exists",
                "--no-owner",
                "--no-acl",
                "--exit-on-error",
                "--single-transaction",
                str(archive),
            ],
            environment,
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    for command in ("backup", "verify", "restore"):
        subparser = subparsers.add_parser(command)
        subparser.add_argument("archive", type=Path)

    args = parser.parse_args(argv)
    url = os.environ.get("CVIS_DATABASE_URL", "").strip()
    if not url:
        print("CVIS_DATABASE_URL is required", file=sys.stderr)
        return 1
    try:
        if args.command == "backup":
            backup(args.archive, url)
        elif args.command == "verify":
            verify(args.archive)
        else:
            restore(args.archive, url)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"PostgreSQL {args.command} failed: {exc}", file=sys.stderr)
        return 1
    print(f"PostgreSQL {args.command} succeeded")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

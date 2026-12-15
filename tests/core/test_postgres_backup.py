import os
from pathlib import Path

import pytest

from scripts import postgres_backup
from scripts.postgres_backup import (
    _connection_settings,
    _postgres_environment,
)


def test_connection_settings_decode_url_credentials_and_ssl_options():
    settings = _connection_settings(
        "postgresql+asyncpg://backup%3Auser:p%40ss%3Aword@db.example.test:5433/cvis"
        "?sslmode=verify-full&sslrootcert=%2Fetc%2Fssl%2Froot.crt"
    )

    assert settings == {
        "PGHOST": "db.example.test",
        "PGPORT": "5433",
        "PGDATABASE": "cvis",
        "PGSSLMODE": "verify-full",
        "PGUSER": "backup:user",
        "_PGPASSWORD_VALUE": "p@ss:word",
        "PGSSLROOTCERT": "/etc/ssl/root.crt",
    }


def test_postgres_password_is_written_to_private_temp_file_not_process_env(monkeypatch):
    monkeypatch.setenv("PGPASSWORD", "stale-password")
    with _postgres_environment(
        "postgresql://backup:p%40ss%3Aword@db.example.test/cvis"
    ) as environment:
        passfile = environment["PGPASSFILE"]
        assert environment["PGHOST"] == "db.example.test"
        assert "PGPASSWORD" not in environment
        if os.name == "posix":
            assert os.stat(passfile).st_mode & 0o777 == 0o600
        assert Path(passfile).read_text(encoding="utf-8") == (
            "db.example.test:5432:cvis:backup:p@ss\\:word\n"
        )

    assert not os.path.exists(passfile)


@pytest.mark.parametrize(
    "url",
    [
        "not-a-url",
        "https://db.example.test/cvis",
        "postgresql:///cvis",
        "postgresql://db.example.test/",
        "postgresql://db.example.test/cvis?sslmode=unsafe",
    ],
)
def test_invalid_database_urls_are_rejected(url):
    with pytest.raises(ValueError):
        _connection_settings(url)


def test_postgres_backup_keeps_credentials_out_of_command_arguments(tmp_path, monkeypatch):
    destination = tmp_path / "accounts.dump"
    calls = []

    def fake_run_client(tool, arguments, environment):
        passfile = environment.get("PGPASSFILE")
        calls.append(
            (
                tool,
                arguments,
                environment,
                Path(passfile).read_text(encoding="utf-8") if passfile else None,
                passfile,
            )
        )
        if tool == "pg_dump":
            Path(arguments[-1].split("=", 1)[1]).write_bytes(b"dump")

    monkeypatch.setattr(postgres_backup, "_run_client", fake_run_client)
    url = "postgresql://backup:private-password@db.example.test/cvis"

    postgres_backup.backup(destination, url)

    dump_call = calls[0]
    assert dump_call[0] == "pg_dump"
    assert url not in dump_call[1]
    assert "private-password" not in " ".join(dump_call[1])
    assert dump_call[3].endswith(":backup:private-password\n")
    assert not Path(dump_call[4]).exists()
    assert calls[1][0] == "pg_restore"
    assert "--file=" in calls[1][1][1]


def test_postgres_restore_uses_clean_single_transaction(tmp_path, monkeypatch):
    archive = tmp_path / "accounts.dump"
    archive.write_bytes(b"dump")
    calls = []
    monkeypatch.setattr(postgres_backup, "verify", lambda path: None)
    monkeypatch.setattr(
        postgres_backup,
        "_run_client",
        lambda tool, arguments, environment: calls.append((tool, arguments)),
    )

    postgres_backup.restore(
        archive, "postgresql://backup:private-password@db.example.test/cvis"
    )

    assert calls[0][0] == "pg_restore"
    assert "--clean" in calls[0][1]
    assert "--single-transaction" in calls[0][1]
    assert "private-password" not in " ".join(calls[0][1])

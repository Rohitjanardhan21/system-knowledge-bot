import math
import os
import platform
import stat
import sys

import psutil
import pytest

import host_telemetry_agent as agent


def test_live_collection_reads_system_metrics():
    psutil.cpu_percent(interval=0.1)

    metrics, network_state = agent._collect_metrics(None)

    assert network_state[0] > 0
    assert metrics["source"] == f"{platform.system().lower()}_host"
    for key in ("cpu_percent", "memory", "disk_percent"):
        assert math.isfinite(metrics[key])
        assert 0 <= metrics[key] <= 100
    for key in ("network_sent_bytes_per_sec", "network_recv_bytes_per_sec"):
        assert math.isfinite(metrics[key])
        assert metrics[key] >= 0


def test_remote_backend_requires_https():
    with pytest.raises(ValueError, match="HTTPS"):
        agent._normalize_backend_url("http://metrics.example.com")

    assert agent._normalize_backend_url("https://metrics.example.com/") == (
        "https://metrics.example.com"
    )
    assert agent._normalize_backend_url("http://127.0.0.1:8020/") == (
        "http://127.0.0.1:8020"
    )


def test_backend_url_cannot_embed_credentials():
    with pytest.raises(ValueError, match="without embedded credentials"):
        agent._normalize_backend_url("https://admin:secret@metrics.example.com")


def test_pair_device_uses_single_use_code(monkeypatch):
    class Response:
        def raise_for_status(self):
            return None

        def json(self):
            return {"credential": "device-scoped-credential"}

    calls = []

    def post(url, **kwargs):
        calls.append((url, kwargs))
        return Response()

    monkeypatch.setattr(agent.requests, "post", post)

    credential = agent._pair_device(
        "https://cvis.example.com",
        "host-agent-test",
        "one-time-code",
    )

    assert credential == "device-scoped-credential"
    assert calls[0][0] == "https://cvis.example.com/devices/pair"
    assert calls[0][1]["json"]["pairing_code"] == "one-time-code"
    assert calls[0][1]["json"]["device"]["device_id"] == "host-agent-test"


def test_pair_mode_prompts_without_putting_code_in_arguments(monkeypatch):
    seen = {}
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "host_telemetry_agent.py",
            "--backend-url",
            "https://cvis.example.com",
            "--pair",
        ],
    )
    monkeypatch.setattr(agent.getpass, "getpass", lambda _prompt: "one-time-code")
    monkeypatch.setattr(
        agent,
        "run",
        lambda backend_url, pairing_code: seen.update(
            backend_url=backend_url,
            pairing_code=pairing_code,
        ),
    )

    assert agent.main() == 0
    assert seen == {
        "backend_url": "https://cvis.example.com",
        "pairing_code": "one-time-code",
    }


@pytest.mark.skipif(os.name == "nt", reason="POSIX permission bits are not portable to Windows")
def test_private_file_is_owner_only(tmp_path):
    credential_file = tmp_path / "host-agent-credential.json"

    agent._write_private_file(credential_file, b"credential")

    assert stat.S_IMODE(credential_file.stat().st_mode) == 0o600

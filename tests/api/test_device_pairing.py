from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from backend.core.auth import auth as auth_module
import backend.main as main


class PairingRedis:
    def __init__(self):
        self.values = {}
        self.hashes = {}

    async def set(self, key, value, *, ex, nx):
        assert ex == 300
        assert nx is True
        if key in self.values:
            return None
        self.values[key] = value
        return True

    async def eval(self, script, numkeys, key):
        assert numkeys == 1
        if "GET" in script:
            return self.values.pop(key, None)
        raise AssertionError("Unexpected Redis script")

    async def exists(self, key):
        return key in self.hashes

    async def hset(self, key, mapping):
        self.hashes[key] = mapping

    async def delete(self, key):
        return self.hashes.pop(key, None) is not None


def test_pairing_code_registers_device_to_signed_in_workspace(monkeypatch):
    redis = PairingRedis()
    monkeypatch.setattr(main, "get_redis", AsyncMock(return_value=redis))
    monkeypatch.setattr(main, "_enforce_auth_rate_limit", AsyncMock())
    monkeypatch.setattr(
        auth_module,
        "_verify_jwt",
        AsyncMock(return_value={
            "sub": "personal-user",
            "scope": "read",
            "workspace_id": "workspace-1",
        }),
    )
    monkeypatch.setattr(main, "create_api_key", AsyncMock(return_value="device-key"))
    monkeypatch.setitem(
        main._devices,
        "host-agent-pairing-test",
        {"workspace_id": "stale-test-entry"},
    )

    try:
        with TestClient(main.app) as client:
            headers = {"Authorization": "Bearer personal-access"}
            live_status = client.get("/os/status", headers=headers)
            assert live_status.status_code == 403

            code_response = client.post(
                "/devices/pairing-codes",
                headers=headers,
            )
            assert code_response.status_code == 200
            pairing_code = code_response.json()["pairing_code"]

            payload = {
                "pairing_code": pairing_code,
                "device": {
                    "device_id": "host-agent-pairing-test",
                    "device_name": "Test workstation",
                    "os": "Windows",
                    "workspace_id": "attacker-selected-workspace",
                },
            }
            paired = client.post("/devices/pair", json=payload)

            assert paired.status_code == 200
            assert paired.json()["workspace_id"] == "workspace-1"
            assert main._devices["host-agent-pairing-test"]["workspace_id"] == "workspace-1"
            devices = client.get("/devices", headers=headers)
            assert any(
                device["device_id"] == "host-agent-pairing-test"
                for device in devices.json()
            )

            reused = client.post("/devices/pair", json=payload)
            assert reused.status_code == 401
    finally:
        main._devices.pop("host-agent-pairing-test", None)

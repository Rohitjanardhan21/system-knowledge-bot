from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend.core.auth import auth as auth_module
import backend.main as main


class RedisCounterStub:
    def __init__(self, fail=False):
        self.counts = {}
        self.fail = fail
        self.keys = []

    async def eval(self, script, numkeys, key, window_s):
        if self.fail:
            raise ConnectionError("Redis unavailable")
        assert numkeys == 1
        assert window_s == 60
        self.keys.append(key)
        self.counts[key] = self.counts.get(key, 0) + 1
        return self.counts[key]


def async_return(value):
    async def _get():
        return value
    return _get


@pytest.fixture
def login_client(monkeypatch):
    monkeypatch.setattr(main, "_USERS", {"admin": "test-admin-pass"})
    monkeypatch.setattr(
        main,
        "issue_token_pair",
        lambda username, scope, demo=False: SimpleNamespace(
            access_token="test-access-token",
            refresh_token="test-refresh-token",
            expires_in=900,
        ),
    )
    with TestClient(main.app, raise_server_exceptions=True) as client:
        yield client


def test_five_failed_logins_return_401(login_client, monkeypatch):
    redis = RedisCounterStub()
    monkeypatch.setattr(main, "get_redis", async_return(redis))

    for _ in range(5):
        response = login_client.post(
            "/auth/login",
            json={"username": "admin", "password": "wrong"},
        )
        assert response.status_code == 401

    assert sorted(redis.counts.values()) == [5, 5]
    assert len(redis.keys) == 10
    assert len(set(redis.keys)) == 2


def test_sixth_failed_login_returns_429(login_client, monkeypatch):
    redis = RedisCounterStub()
    monkeypatch.setattr(main, "get_redis", async_return(redis))

    for _ in range(5):
        login_client.post(
            "/auth/login",
            json={"username": "admin", "password": "wrong"},
        )

    response = login_client.post(
        "/auth/login",
        json={"username": "admin", "password": "wrong"},
    )
    assert response.status_code == 429


def test_valid_login_still_works_after_five_failures(
    login_client, monkeypatch
):
    redis = RedisCounterStub()
    monkeypatch.setattr(main, "get_redis", async_return(redis))

    for _ in range(5):
        login_client.post(
            "/auth/login",
            json={"username": "admin", "password": "wrong"},
        )

    response = login_client.post(
        "/auth/login",
        json={"username": "admin", "password": "test-admin-pass"},
    )

    assert response.status_code == 200
    assert response.json()["access_token"] == "test-access-token"


@pytest.mark.parametrize("redis", [None, RedisCounterStub(fail=True)])
def test_login_fails_closed_when_redis_is_unavailable(
    login_client, monkeypatch, redis
):
    monkeypatch.setattr(main, "get_redis", async_return(redis))

    response = login_client.post(
        "/auth/login",
        json={"username": "admin", "password": "wrong"},
    )

    assert response.status_code == 503


def test_demo_access_is_enabled_by_default(login_client, monkeypatch):
    monkeypatch.delenv("CVIS_DEMO_ACCESS", raising=False)

    assert login_client.get("/auth/options").json() == {
        "demo_access_enabled": True
    }
    redis = RedisCounterStub()
    monkeypatch.setattr(main, "get_redis", async_return(redis))

    response = login_client.post("/auth/demo")
    assert response.status_code == 200


def test_demo_access_can_be_disabled_explicitly(login_client, monkeypatch):
    monkeypatch.setenv("CVIS_DEMO_ACCESS", "false")

    assert login_client.get("/auth/options").json() == {
        "demo_access_enabled": False
    }
    response = login_client.post("/auth/demo")
    assert response.status_code == 404


def test_demo_access_issues_a_rate_limited_read_token(
    login_client, monkeypatch
):
    monkeypatch.setenv("CVIS_DEMO_ACCESS", "true")
    redis = RedisCounterStub()
    monkeypatch.setattr(main, "get_redis", async_return(redis))
    issued = {}

    def issue_pair(username, scope, demo=False):
        issued.update(username=username, scope=scope, demo=demo)
        return SimpleNamespace(
            access_token="demo-access-token",
            refresh_token="demo-refresh-token",
            expires_in=900,
        )

    monkeypatch.setattr(main, "issue_token_pair", issue_pair)

    response = login_client.post("/auth/demo")

    assert response.status_code == 200
    assert response.json()["access_token"] == "demo-access-token"
    assert issued == {"username": "demo-viewer", "scope": "read", "demo": True}
    assert len(redis.keys) == 1
    assert ":demo-entry:" in redis.keys[0]


def test_demo_token_cannot_use_write_methods(login_client, monkeypatch):
    async def verify_demo_token(_token):
        return {"sub": "demo-viewer", "scope": "read", "demo": True}

    monkeypatch.setattr(auth_module, "_verify_jwt", verify_demo_token)
    headers = {"Authorization": "Bearer demo-access-token"}

    read_response = login_client.get("/auth/me", headers=headers)
    live_status_response = login_client.get("/os/status", headers=headers)
    devices_response = login_client.get("/devices", headers=headers)
    pairing_response = login_client.post(
        "/devices/pairing-codes",
        headers=headers,
    )
    demo_response = login_client.get("/demo/overview", headers=headers)
    write_response = login_client.post(
        "/diagnostics/analyze",
        headers=headers,
        json={"content": "sample error"},
    )

    assert read_response.status_code == 200
    assert read_response.json()["demo"] is True
    assert live_status_response.status_code == 403
    assert devices_response.status_code == 403
    assert pairing_response.status_code == 403
    assert demo_response.status_code == 200
    assert demo_response.json()["source"] == "synthetic_demo"
    assert write_response.status_code == 403
    assert write_response.json()["detail"] == "Demo sessions are read-only"


@pytest.mark.parametrize("invalid_count", [True, False, "5", None, 5.0])
def test_login_fails_closed_on_invalid_redis_counter(
    login_client, monkeypatch, invalid_count
):
    class InvalidCounterRedis:
        async def eval(self, script, numkeys, key, window_s):
            return invalid_count

    monkeypatch.setattr(
        main, "get_redis", async_return(InvalidCounterRedis())
    )

    response = login_client.post(
        "/auth/login",
        json={"username": "admin", "password": "wrong"},
    )

    assert response.status_code == 503

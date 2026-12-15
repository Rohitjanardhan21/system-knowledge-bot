"""
CVIS v9 — auth.py
Dual-mode authentication:
  1. API Keys  — static tokens in Redis/env, fast lookup, for machine-to-machine
  2. JWT Bearer — short-lived (15min) + refresh (7d) for browser sessions

Scopes:
  read    → GET /os /ml/status
  write   → POST /ml/scores, trigger simulations
  admin   → /models (versioning), /alerts (config), /auth (user mgmt)

All protected routes use: Depends(require_scope("read"))
Public routes:           /health, /nginx-health, /docs, /openapi.json
"""

import os
import time
import uuid
import hashlib
import secrets
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Header as _Header, HTTPException, Request, Security, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials, APIKeyHeader

log = logging.getLogger("cvis.auth")

# ── Optional deps ─────────────────────────────────────────
try:
    import jwt as _jwt  # PyJWT

    JWT_OK = True
except ImportError:
    JWT_OK = False
    log.warning("PyJWT not installed — JWT auth disabled, API-key only")

try:
    import bcrypt as _bcrypt  # noqa: F401

    BCRYPT_OK = True
except ImportError:
    BCRYPT_OK = False

try:
    import redis.asyncio as aioredis

    REDIS_OK = True
except ImportError:
    REDIS_OK = False


# ── Config ────────────────────────────────────────────────
def _read_secret(env_key: str) -> str:
    """
    Read a secret from:
      1. /run/secrets/<lower_key>  (Docker Swarm secrets — most secure)
      2. <env_key>_FILE env var    (path to any secret file)
      3. <env_key> env var         (plain env var — OK for dev, avoid in prod)
    """
    # 1. Docker Swarm secret file
    swarm_path = f"/run/secrets/{env_key.lower()}"
    if os.path.exists(swarm_path):
        return open(swarm_path).read().strip()
    # 2. Explicit file path in env
    file_path = os.environ.get(f"{env_key}_FILE")
    if file_path and os.path.exists(file_path):
        return open(file_path).read().strip()
    # 3. Plain env var (dev / docker-compose with env_file)
    return os.environ.get(env_key, "")


_ENV_MODE = os.environ.get("ENV", "").strip().lower()
_DEVELOPMENT_MODES = {"dev", "development"}
JWT_SECRET = _read_secret("JWT_SECRET")
if not JWT_SECRET:
    if _ENV_MODE not in _DEVELOPMENT_MODES:
        raise RuntimeError(
            "JWT_SECRET must be configured; generated signing secrets are "
            "allowed only when ENV is explicitly dev or development"
        )
    JWT_SECRET = secrets.token_hex(32)
    log.warning("JWT_SECRET is unset; using a process-local development secret")
JWT_ALGORITHM = "HS256"
ACCESS_TTL_S = int(os.environ.get("JWT_ACCESS_TTL_S", "900"))  # 15 min
REFRESH_TTL_S = int(os.environ.get("JWT_REFRESH_TTL_S", "604800"))  # 7 days

# Bootstrap admin API key
BOOTSTRAP_API_KEY = _read_secret("CVIS_API_KEY")
_api_key_store: dict[str, dict] = {}  # sha256(key) → {name, scope, created_at}
_redis_backed_api_keys: set[str] = set()  # hashes successfully persisted to Redis

if not BOOTSTRAP_API_KEY:
    if _ENV_MODE not in _DEVELOPMENT_MODES:
        raise RuntimeError(
            "CVIS_API_KEY must be configured; generated bootstrap keys are "
            "allowed only when ENV is explicitly dev or development"
        )
    BOOTSTRAP_API_KEY = secrets.token_urlsafe(32)
    log.warning("CVIS_API_KEY is unset; using a process-local development key")

_hash = hashlib.sha256(BOOTSTRAP_API_KEY.encode()).hexdigest()
_api_key_store[_hash] = {
    "name": "bootstrap",
    "scope": "admin",
    "created_at": time.time(),
}

# ── Redis connection (for token revocation + key store) ───
_redis_client = None


async def get_redis():
    global _redis_client
    if _redis_client is None and REDIS_OK:
        try:
            _redis_client = aioredis.from_url(
                os.environ.get("REDIS_URL", "redis://redis:6379/0"),
                decode_responses=True,
                socket_connect_timeout=3,
            )
            await _redis_client.ping()
        except Exception:
            client = _redis_client
            _redis_client = None
            if client is not None:
                try:
                    await client.aclose()
                except Exception:
                    log.exception("Failed to close unavailable Redis client")
    return _redis_client


async def close_redis_client():
    """Close the cached Redis client during application shutdown."""
    global _redis_client
    client = _redis_client
    _redis_client = None
    if client is not None:
        try:
            await client.aclose()
        except Exception:
            log.exception("Failed to close Redis authentication client")


# ── Schemes ───────────────────────────────────────────────
bearer_scheme = HTTPBearer(auto_error=False)
api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)


# ── Token structures ──────────────────────────────────────
class TokenPair:
    def __init__(self, access: str, refresh: str, expires_in: int):
        self.access_token = access
        self.refresh_token = refresh
        self.token_type = "bearer"
        self.expires_in = expires_in


def _issue_access_token(
    subject: str,
    scope: str,
    workspace_id: str | None = None,
    demo: bool = False,
) -> str:
    if not JWT_OK:
        raise HTTPException(501, "JWT not available — use API key")
    now = datetime.now(timezone.utc)
    payload = {
        "sub": subject,
        "scope": scope,
        "iat": now,
        "exp": now + timedelta(seconds=ACCESS_TTL_S),
        "jti": uuid.uuid4().hex,
        "type": "access",
    }
    if workspace_id:
        payload["workspace_id"] = workspace_id
    if demo:
        payload["demo"] = True
    return _jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _issue_refresh_token(
    subject: str,
    scope: str,
    workspace_id: str | None = None,
    demo: bool = False,
) -> str:
    if not JWT_OK:
        raise HTTPException(501, "JWT not available")
    now = datetime.now(timezone.utc)
    payload = {
        "sub": subject,
        "scope": scope,
        "iat": now,
        "exp": now + timedelta(seconds=REFRESH_TTL_S),
        "jti": uuid.uuid4().hex,
        "type": "refresh",
    }
    if workspace_id:
        payload["workspace_id"] = workspace_id
    if demo:
        payload["demo"] = True
    return _jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def issue_token_pair(
    subject: str,
    scope: str = "read",
    workspace_id: str | None = None,
    demo: bool = False,
) -> TokenPair:
    return TokenPair(
        access=_issue_access_token(subject, scope, workspace_id, demo),
        refresh=_issue_refresh_token(subject, scope, workspace_id, demo),
        expires_in=ACCESS_TTL_S,
    )


async def _verify_jwt(token: str) -> dict:
    if not JWT_OK:
        raise HTTPException(501, "JWT not available")
    try:
        payload = _jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except _jwt.ExpiredSignatureError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Token expired")
    except _jwt.InvalidTokenError as e:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, f"Invalid token: {e}")

    if payload.get("type") != "access":
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not an access token")

    jti = payload.get("jti")
    if not isinstance(jti, str) or not jti:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Token is missing a JTI")

    # JWT authentication requires a successful revocation check.
    redis = await get_redis()
    if redis is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Token revocation verification is temporarily unavailable",
        )
    try:
        revoked = await redis.get(f"revoked_jti:{jti}")
    except Exception as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Token revocation verification is temporarily unavailable",
        ) from exc
    if revoked:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Token revoked")

    return payload


async def _verify_api_key(key: str) -> dict:
    h = hashlib.sha256(key.encode()).hexdigest()
    entry = _api_key_store.get(h)

    # Keys persisted to Redis must be checked against Redis on every request.
    # This prevents another worker's revocation from being bypassed by a stale
    # in-memory cache entry.
    if h in _redis_backed_api_keys:
        redis = await get_redis()
        if redis is None:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "API-key verification is temporarily unavailable",
            )
        try:
            raw = await redis.hgetall(f"api_key:{h}")
        except Exception as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "API-key verification is temporarily unavailable",
            ) from exc
        if not raw:
            _api_key_store.pop(h, None)
            _redis_backed_api_keys.discard(h)
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API key")
        return raw

    # Local-only bootstrap/development keys remain usable without Redis.
    if entry:
        return entry

    # Keys created by another worker or before this process started.
    redis = await get_redis()
    if redis is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "API-key verification is temporarily unavailable",
        )
    try:
        raw = await redis.hgetall(f"api_key:{h}")
        if raw:
            return raw
    except Exception as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "API-key verification is temporarily unavailable",
        ) from exc

    raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API key")


# ── Main dependency: require_scope ────────────────────────
SCOPE_ORDER = ["read", "write", "admin"]


def _scope_gte(have: str, need: str) -> bool:
    try:
        return SCOPE_ORDER.index(have) >= SCOPE_ORDER.index(need)
    except ValueError:
        return False


def require_scope(needed: str = "read"):
    """
    FastAPI dependency factory.
    Usage:  Depends(require_scope("admin"))
    """

    async def _check(
        request: Request,
        bearer: Optional[HTTPAuthorizationCredentials] = Security(bearer_scheme),
        api_key: Optional[str] = Security(api_key_header),
    ) -> dict:
        principal: Optional[dict] = None

        if bearer and bearer.credentials:
            principal = await _verify_jwt(bearer.credentials)
            principal["_source"] = "jwt"
        elif api_key:
            principal = await _verify_api_key(api_key)
            principal["_source"] = "api_key"
        else:
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                "Provide Bearer token or X-API-Key header",
                headers={"WWW-Authenticate": "Bearer"},
            )

        scope = principal.get("scope", "read")
        if principal.get("demo") is True:
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN,
                    "Demo sessions are read-only",
                )
            if request.url.path.rstrip("/") not in {
                "/auth/me",
                "/demo/overview",
            }:
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN,
                    "Demo sessions can only access demo data",
                )
        elif principal.get("workspace_id"):
            path = request.url.path.rstrip("/")
            workspace_device_read = request.method == "GET" and (
                path == "/devices"
                or (path.startswith("/devices/") and path.count("/") == 2)
            )
            if not (
                (
                    request.method == "GET"
                    and path
                    in {
                        "/auth/me",
                        "/demo/overview",
                    }
                )
                or workspace_device_read
                or (request.method == "POST" and path == "/devices/pairing-codes")
            ):
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN,
                    "Personal accounts can only access their own device data",
                )
        if not _scope_gte(scope, needed):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                f"Scope '{scope}' insufficient — need '{needed}'",
            )
        return principal

    return _check


# ── API key management ────────────────────────────────────
async def create_api_key(
    name: str, scope: str = "read", device_id: str | None = None
) -> str:
    key = secrets.token_urlsafe(32)
    h = hashlib.sha256(key.encode()).hexdigest()
    entry = {"name": name, "scope": scope, "created_at": str(time.time())}
    if device_id:
        entry["device_id"] = device_id

    redis = await get_redis()
    if redis:
        try:
            await redis.hset(f"api_key:{h}", mapping=entry)
        except Exception as exc:
            log.error("API-key persistence failed; key was not issued")
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "API-key storage is temporarily unavailable",
            ) from exc
        _redis_backed_api_keys.add(h)
    else:
        mode = os.environ.get("ENV", "").strip().lower()
        if mode not in {"dev", "development", "test", "testing"}:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "API-key storage is unavailable",
            )

    # Cache only after persistence succeeds, or in explicit development mode.
    _api_key_store[h] = entry
    return key  # shown once — caller must store it


async def revoke_api_key(key_hash: str) -> bool:
    bootstrap_hash = hashlib.sha256(BOOTSTRAP_API_KEY.encode()).hexdigest()
    if secrets.compare_digest(key_hash, bootstrap_hash):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The bootstrap API key must be rotated through configuration",
        )

    local_exists = key_hash in _api_key_store
    redis_backed = key_hash in _redis_backed_api_keys
    redis = await get_redis()

    if redis is None:
        if redis_backed or not local_exists:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Cannot verify API-key revocation while Redis is unavailable",
            )
        # A key known to be local-only can be revoked in this worker.
        _api_key_store.pop(key_hash, None)
        _redis_backed_api_keys.discard(key_hash)
        return True

    try:
        deleted = await redis.delete(f"api_key:{key_hash}")
    except Exception as exc:
        log.error("API-key revocation failed because Redis deletion failed")
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "API-key revocation could not be confirmed",
        ) from exc

    if not local_exists and not deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "API key not found")

    # Remove the local cache only after Redis deletion succeeds.
    _api_key_store.pop(key_hash, None)
    _redis_backed_api_keys.discard(key_hash)
    return True


async def revoke_jwt(jti: str, ttl: int = REFRESH_TTL_S):
    """Add a JTI to Redis blocklist or fail without claiming revocation."""
    if not isinstance(jti, str) or not jti:
        raise ValueError("jti is required")
    redis = await get_redis()
    if redis is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Token revocation storage is temporarily unavailable",
        )
    try:
        await redis.set(f"revoked_jti:{jti}", "1", ex=ttl)
    except Exception as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Token revocation could not be confirmed",
        ) from exc


async def revoke_token(token: str) -> None:
    if not JWT_OK:
        raise HTTPException(501, "JWT not available")
    try:
        payload = _jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except _jwt.InvalidTokenError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token") from exc
    jti = payload.get("jti")
    expires_at = payload.get("exp")
    if (
        not isinstance(jti, str)
        or not jti
        or isinstance(expires_at, bool)
        or not isinstance(expires_at, (int, float))
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
    await revoke_jwt(jti, max(1, int(expires_at - time.time())))


async def _consume_refresh_jti(jti: str, expires_at: int) -> None:
    """Atomically mark a refresh JTI used; reject replay and storage failure."""
    if not isinstance(jti, str) or not jti:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "Refresh token is missing a JTI"
        )

    ttl = int(expires_at - time.time())
    if ttl <= 0:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Refresh token expired")

    redis = await get_redis()
    if redis is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Refresh-token verification is temporarily unavailable",
        )
    try:
        consumed = await redis.set(
            f"revoked_jti:{jti}",
            "1",
            ex=ttl,
            nx=True,
        )
    except Exception as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Refresh-token verification is temporarily unavailable",
        ) from exc
    if not consumed:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Refresh token already used")


async def refresh_access_token(refresh_token: str) -> TokenPair:
    if not JWT_OK:
        raise HTTPException(501, "JWT not available")
    try:
        payload = _jwt.decode(refresh_token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except _jwt.InvalidTokenError as e:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(e))
    if payload.get("type") != "refresh":
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not a refresh token")
    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "Refresh token has no subject"
        )
    expires_at = payload.get("exp")
    if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Refresh token has no expiry")

    # SET NX is a single-use check-and-consume, including concurrent requests.
    await _consume_refresh_jti(payload.get("jti"), int(expires_at))
    workspace_id = payload.get("workspace_id")
    if workspace_id is not None and (
        not isinstance(workspace_id, str) or not workspace_id
    ):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Refresh token has an invalid workspace",
        )
    return issue_token_pair(
        subject,
        payload.get("scope", "read"),
        workspace_id,
        demo=payload.get("demo") is True,
    )


# ─────────────────────────────────────────────────────────
# SIMPLE API-KEY GUARD  (the pattern the docs describe)
# ─────────────────────────────────────────────────────────
# Three ready-to-use FastAPI dependencies that map to the
# READ / WRITE / ADMIN protection levels.
#
# Usage in routes:
#   from backend.core.auth.auth import read_guard, write_guard, admin_guard
#
#   @app.get("/os/status")                          # public
#   @app.post("/ml/scores", dependencies=[Depends(read_guard)])
#   @app.post("/models/save", dependencies=[Depends(admin_guard)])
#
# These are thin wrappers around require_scope() — the same
# JWT + API-key logic applies underneath.

read_guard = require_scope("read")
write_guard = require_scope("write")
admin_guard = require_scope("admin")


# Minimal standalone guard — zero JWT, just X-API-Key header.
# Drop this in for the simplest possible protection pattern:
#
#   @app.post("/models/save", dependencies=[Depends(require_api_key)])
#
def require_api_key(x_api_key: str = _Header(default=None)):
    """
    Simplest possible guard: checks X-API-Key == CVIS_API_KEY env var.
    Suitable for single-tenant / internal deployments.
    For multi-tenant or user-level access, use require_scope() instead.
    """
    expected = BOOTSTRAP_API_KEY
    if not x_api_key or x_api_key != expected:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-API-Key",
            headers={"WWW-Authenticate": "ApiKey"},
        )
    return {"name": "api-key-user", "scope": "admin"}

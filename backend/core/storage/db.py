

"""
CVIS v9 — db.py
Lightweight SQLite persistence via aiosqlite.
Stores: alert history, intervention log, event log, metric snapshots.
Falls back silently to in-memory if aiosqlite is not installed.
"""

import json, logging, os, sys, time
from typing import Optional

log = logging.getLogger("cvis.db")

# ── DB Path — Windows-aware ───────────────────────────────
# On Linux/Docker the default is /app/data/cvis.db.
# On Windows that path doesn't exist, so fall back to a
# path relative to this file's location.
if sys.platform == "win32":
    _DEFAULT_DB = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))),
        "data", "cvis.db"
    )
else:
    _DEFAULT_DB = "/app/data/cvis.db"

DB_PATH = os.environ.get("DB_PATH", _DEFAULT_DB)

# Ensure the data directory exists before trying to open the DB
try:
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
except Exception:
    pass

try:
    import aiosqlite
    SQLITE_OK = True
except ImportError:
    SQLITE_OK = False
    log.warning("aiosqlite not installed — history will not survive restarts (pip install aiosqlite)")

# ── Schema ────────────────────────────────────────────────
_SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts (
    id                TEXT    PRIMARY KEY,
    rule_id           TEXT    NOT NULL,
    severity          TEXT    NOT NULL,
    message           TEXT    NOT NULL,
    metrics           TEXT,
    fired_at          REAL    NOT NULL,
    resolved_at       REAL,
    sent_to           TEXT,
    lifecycle_version INTEGER NOT NULL DEFAULT 1,
    device_id         TEXT,
    device_name       TEXT,
    acknowledged_at   REAL,
    snoozed_until     REAL
);
CREATE INDEX IF NOT EXISTS idx_alerts_fired_at ON alerts(fired_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_severity  ON alerts(severity);

CREATE TABLE IF NOT EXISTS interventions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    type        TEXT    NOT NULL,
    text        TEXT    NOT NULL,
    anomaly     REAL,
    ctx_key     TEXT,
    ts          REAL    NOT NULL DEFAULT (unixepoch('now', 'subsec'))
);
CREATE INDEX IF NOT EXISTS idx_interventions_ts ON interventions(ts DESC);

CREATE TABLE IF NOT EXISTS events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    severity    TEXT    NOT NULL,
    message     TEXT    NOT NULL,
    ts          REAL    NOT NULL DEFAULT (unixepoch('now', 'subsec'))
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);

CREATE TABLE IF NOT EXISTS metric_snapshots (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   TEXT,
    cpu         REAL,
    mem         REAL,
    disk        REAL,
    net         REAL,
    anomaly     REAL,
    health      REAL,
    ensemble    REAL,
    ts          REAL    NOT NULL DEFAULT (unixepoch('now', 'subsec'))
);
CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON metric_snapshots(ts DESC);

CREATE TABLE IF NOT EXISTS metric_snapshot_hourly (
    device_id   TEXT NOT NULL DEFAULT '',
    bucket_ts   INTEGER NOT NULL,
    samples     INTEGER NOT NULL DEFAULT 0,
    cpu_avg     REAL NOT NULL DEFAULT 0,
    mem_avg     REAL NOT NULL DEFAULT 0,
    disk_avg    REAL NOT NULL DEFAULT 0,
    net_avg     REAL NOT NULL DEFAULT 0,
    anomaly_avg REAL NOT NULL DEFAULT 0,
    health_avg  REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (device_id, bucket_ts)
);
CREATE INDEX IF NOT EXISTS idx_snapshot_hourly_ts
ON metric_snapshot_hourly(bucket_ts DESC);

CREATE TABLE IF NOT EXISTS incidents (
    incident_id      TEXT PRIMARY KEY,
    device_id        TEXT,
    failure_type     TEXT NOT NULL,
    severity         TEXT,
    status           TEXT NOT NULL DEFAULT 'open',

    started_at       REAL,
    detected_at      REAL,
    predicted_at     REAL,
    occurred_at      REAL,
    resolved_at      REAL,

    root_cause       TEXT,
    evidence         TEXT,
    metadata         TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_device_ts
ON incidents(device_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_type_ts
ON incidents(failure_type, occurred_at DESC);


CREATE TABLE IF NOT EXISTS predictions (
    prediction_id       TEXT PRIMARY KEY,
    device_id           TEXT,

    failure_type        TEXT NOT NULL,
    created_at          REAL NOT NULL,
    expected_at         REAL,

    confidence          REAL,
    risk_score          REAL,
    lead_time_seconds   REAL,

    status              TEXT NOT NULL DEFAULT 'active',

    evidence            TEXT,
    model_version       TEXT
);

CREATE INDEX IF NOT EXISTS idx_predictions_device_ts
ON predictions(device_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_predictions_status
ON predictions(status);


CREATE TABLE IF NOT EXISTS prediction_outcomes (
    prediction_id       TEXT PRIMARY KEY,
    incident_id         TEXT,

    outcome             TEXT NOT NULL,
    lead_time_seconds   REAL,

    false_positive      INTEGER NOT NULL DEFAULT 0,
    false_negative      INTEGER NOT NULL DEFAULT 0,
    prevented           INTEGER NOT NULL DEFAULT 0,

    validated_at        REAL,

    FOREIGN KEY(prediction_id)
        REFERENCES predictions(prediction_id),

    FOREIGN KEY(incident_id)
        REFERENCES incidents(incident_id)
);

CREATE INDEX IF NOT EXISTS idx_prediction_outcomes_incident
ON prediction_outcomes(incident_id);

CREATE TABLE IF NOT EXISTS prediction_actions (
    execution_id       TEXT PRIMARY KEY,
    prediction_id      TEXT,
    action_id          TEXT NOT NULL,
    status              TEXT NOT NULL,
    started_at         REAL NOT NULL,
    completed_at       REAL,
    verified_at        REAL,
    rolled_back_at     REAL,
    result             TEXT,
    verification       TEXT,
    metadata           TEXT
);

CREATE INDEX IF NOT EXISTS idx_prediction_actions_prediction
ON prediction_actions(prediction_id, started_at DESC);
"""

# ─────────────────────────────────────────────────────────
#  Connection pool
# ─────────────────────────────────────────────────────────
_conn: Optional[object] = None

async def get_db():
    global _conn
    if not SQLITE_OK:
        return None
    if _conn is None:
        try:
            # Ensure directory exists right before connecting
            os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
            _conn = await aiosqlite.connect(DB_PATH, check_same_thread=False)
            _conn.row_factory = aiosqlite.Row
            await _conn.executescript(_SCHEMA)

            # Backward-compatible prediction schema migration.
            async with _conn.execute("PRAGMA table_info(predictions)") as cur:
                prediction_columns = {row["name"] for row in await cur.fetchall()}

            if "acknowledged" not in prediction_columns:
                await _conn.execute(
                    """
                    ALTER TABLE predictions
                    ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0
                    """
                )
                log.info("Added predictions.acknowledged column")

            await _conn.commit()

            # Backward-compatible schema migration.
            # Existing alerts keep lifecycle_version=1.
            async with _conn.execute("PRAGMA table_info(alerts)") as cur:
                columns = {row["name"] for row in await cur.fetchall()}

            if "lifecycle_version" not in columns:
                await _conn.execute(
                    """
                    ALTER TABLE alerts
                    ADD COLUMN lifecycle_version INTEGER NOT NULL DEFAULT 1
                    """
                )
                await _conn.commit()
                log.info("Added alerts.lifecycle_version column")

            # Add device identity columns to existing databases.
            if "device_id" not in columns:
                await _conn.execute(
                    "ALTER TABLE alerts ADD COLUMN device_id TEXT"
                )
                log.info("Added alerts.device_id column")

            if "device_name" not in columns:
                await _conn.execute(
                    "ALTER TABLE alerts ADD COLUMN device_name TEXT"
                )
                log.info("Added alerts.device_name column")

            if "acknowledged_at" not in columns:
                await _conn.execute(
                    "ALTER TABLE alerts ADD COLUMN acknowledged_at REAL"
                )
                log.info("Added alerts.acknowledged_at column")

            if "snoozed_until" not in columns:
                await _conn.execute(
                    "ALTER TABLE alerts ADD COLUMN snoozed_until REAL"
                )
                log.info("Added alerts.snoozed_until column")

            await _conn.execute(
                """
                CREATE TABLE IF NOT EXISTS alert_process_suppressions (
                    process_name TEXT PRIMARY KEY,
                    suppressed_until REAL NOT NULL
                )
                """
            )

            await _conn.commit()

            async with _conn.execute("PRAGMA table_info(metric_snapshots)") as cur:
                snapshot_columns = {row["name"] for row in await cur.fetchall()}
            if "device_id" not in snapshot_columns:
                await _conn.execute(
                    "ALTER TABLE metric_snapshots ADD COLUMN device_id TEXT"
                )
                log.info("Added metric_snapshots.device_id column")
                await _conn.commit()

            await _conn.execute("PRAGMA journal_mode=WAL")
            await _conn.execute("PRAGMA synchronous=NORMAL")
            await _conn.commit()
            log.info("SQLite opened: %s", DB_PATH)
        except Exception as e:
            log.warning("SQLite unavailable (%s) — running without persistence", e)
            _conn = None
            return None
    return _conn

async def close_db():
    global _conn
    if _conn:
        try:
            await _conn.close()
        except Exception:
            pass
        _conn = None

# ─────────────────────────────────────────────────────────
#  ALERTS
# ─────────────────────────────────────────────────────────

async def _migrate_alert_device_columns(db):
    """Add remote-device identity columns to existing alert databases."""
    try:
        async with db.execute("PRAGMA table_info(alerts)") as cur:
            columns = {row["name"] for row in await cur.fetchall()}

        if "device_id" not in columns:
            await db.execute("ALTER TABLE alerts ADD COLUMN device_id TEXT")

        if "device_name" not in columns:
            await db.execute("ALTER TABLE alerts ADD COLUMN device_name TEXT")

        await db.commit()
    except Exception as e:
        log.error("Alert device-column migration failed: %s", e)
        raise

async def save_alert(alert) -> bool:
    """Persist a newly created lifecycle-v2 alert."""
    db = await get_db()
    if not db:
        return False

    try:
        await db.execute(
            """
            INSERT OR REPLACE INTO alerts
            (
                id,
                rule_id,
                severity,
                message,
                metrics,
                fired_at,
                resolved_at,
                sent_to,
                lifecycle_version,
                device_id,
                device_name,
                acknowledged_at,
                snoozed_until
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                alert.alert_id,
                alert.rule_id,
                alert.severity,
                alert.message,
                json.dumps(alert.metrics),
                alert.fired_at,
                alert.resolved_at,
                json.dumps(alert.sent_to),
                2,
                getattr(alert, "device_id", None),
                getattr(alert, "device_name", None),
                getattr(alert, "acknowledged_at", None),
                getattr(alert, "snoozed_until", None),
            ),
        )

        await db.commit()

        await db.execute(
            """
            DELETE FROM alerts
            WHERE id NOT IN (
                SELECT id
                FROM alerts
                ORDER BY fired_at DESC
                LIMIT 1000
            )
            """
        )

        await db.commit()
        return True

    except Exception as e:
        log.error("save_alert: %s", e)
        return False


async def acknowledge_alert(alert_id: str, acknowledged_at: float) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        cursor = await db.execute(
            "UPDATE alerts SET acknowledged_at = ? WHERE id = ?",
            (acknowledged_at, alert_id),
        )
        await db.commit()
        return cursor.rowcount > 0
    except Exception as e:
        log.error("acknowledge_alert: %s", e)
        return False


async def snooze_alert(alert_id: str, snoozed_until: float) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        cursor = await db.execute(
            "UPDATE alerts SET snoozed_until = ? WHERE id = ?",
            (snoozed_until, alert_id),
        )
        await db.commit()
        return cursor.rowcount > 0
    except Exception as e:
        log.error("snooze_alert: %s", e)
        return False


async def unsnooze_alert(alert_id: str) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        cursor = await db.execute(
            "UPDATE alerts SET snoozed_until = NULL WHERE id = ?",
            (alert_id,),
        )
        await db.commit()
        return cursor.rowcount > 0
    except Exception as e:
        log.error("unsnooze_alert: %s", e)
        return False


async def save_process_suppression(process_name: str, suppressed_until: float) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute(
            """
            INSERT INTO alert_process_suppressions (process_name, suppressed_until)
            VALUES (?, ?)
            ON CONFLICT(process_name) DO UPDATE SET suppressed_until = excluded.suppressed_until
            """,
            (process_name, suppressed_until),
        )
        await db.commit()
        return True
    except Exception as e:
        log.error("save_process_suppression: %s", e)
        return False


async def remove_process_suppression(process_name: str) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        cursor = await db.execute(
            "DELETE FROM alert_process_suppressions WHERE process_name = ?",
            (process_name,),
        )
        await db.commit()
        return cursor.rowcount > 0
    except Exception as e:
        log.error("remove_process_suppression: %s", e)
        return False


async def load_process_suppressions(now: float) -> dict[str, float]:
    db = await get_db()
    if not db:
        return {}
    try:
        await db.execute(
            "DELETE FROM alert_process_suppressions WHERE suppressed_until <= ?",
            (now,),
        )
        await db.commit()
        async with db.execute(
            "SELECT process_name, suppressed_until FROM alert_process_suppressions"
        ) as cur:
            return {
                row["process_name"]: float(row["suppressed_until"])
                for row in await cur.fetchall()
            }
    except Exception as e:
        log.error("load_process_suppressions: %s", e)
        return {}




async def resolve_alert(alert_id: str, resolved_at: float) -> bool:
    """Mark an active alert as resolved in SQLite."""
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute(
            """
            UPDATE alerts
            SET resolved_at = ?
            WHERE id = ?
              AND resolved_at IS NULL
            """,
            (resolved_at, alert_id),
        )
        await db.commit()
        return True
    except Exception as e:
        log.error("resolve_alert: %s", e)
        return False


async def load_active_alerts() -> list[dict]:
    """
    Load unresolved lifecycle-v2 alerts.

    Lifecycle-v1 alerts are historical records from before
    active-incident tracking was introduced.
    """
    db = await get_db()
    if not db:
        return []

    try:
        async with db.execute(
            """
            SELECT *
            FROM alerts
            WHERE resolved_at IS NULL
              AND lifecycle_version = 2
            ORDER BY fired_at DESC
            """
        ) as cur:
            rows = await cur.fetchall()

        out = []

        for r in rows:
            d = dict(r)
            d["metrics"] = json.loads(d["metrics"] or "{}")
            d["sent_to"] = json.loads(d["sent_to"] or "[]")
            out.append(d)

        return out

    except Exception as e:
        log.error("load_active_alerts: %s", e)
        return []


async def load_alerts(
    limit: int = 200,
    severity: str = None,
    device_ids: set[str] | None = None,
) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    if device_ids is not None and not device_ids:
        return []
    try:
        q = "SELECT * FROM alerts"
        params = []
        filters = []
        if severity:
            filters.append("severity = ?")
            params.append(severity)
        if device_ids is not None:
            placeholders = ",".join("?" for _ in device_ids)
            filters.append(f"device_id IN ({placeholders})")
            params.extend(sorted(device_ids))
        if filters:
            q += " WHERE " + " AND ".join(filters)
        q += f" ORDER BY fired_at DESC LIMIT {int(limit)}"
        async with db.execute(q, params) as cur:
            rows = await cur.fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["metrics"] = json.loads(d["metrics"] or "{}")
            d["sent_to"] = json.loads(d["sent_to"] or "[]")
            out.append(d)
        return out
    except Exception as e:
        log.error("load_alerts: %s", e)
        return []

async def count_alerts_by_severity() -> dict:
    db = await get_db()
    if not db:
        return {}
    try:
        async with db.execute(
            "SELECT severity, COUNT(*) as n FROM alerts GROUP BY severity"
        ) as cur:
            return {r["severity"]: r["n"] for r in await cur.fetchall()}
    except Exception:
        return {}

# ─────────────────────────────────────────────────────────
#  INTERVENTIONS
# ─────────────────────────────────────────────────────────
async def save_intervention(type_: str, text: str, anomaly: float = 0, ctx_key: str = "") -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute(
            "INSERT INTO interventions (type, text, anomaly, ctx_key, ts) VALUES (?,?,?,?,?)",
            (type_, text, anomaly, ctx_key, time.time())
        )
        await db.commit()
        return True
    except Exception as e:
        log.error("save_intervention: %s", e)
        return False

async def load_interventions(limit: int = 50) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    try:
        async with db.execute(
            "SELECT * FROM interventions ORDER BY ts DESC LIMIT ?", (limit,)
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception:
        return []

# ─────────────────────────────────────────────────────────
#  EVENTS
# ─────────────────────────────────────────────────────────
async def save_event(severity: str, message: str) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute(
            "INSERT INTO events (severity, message, ts) VALUES (?,?,?)",
            (severity, message, time.time())
        )
        await db.commit()
        await db.execute(
            "DELETE FROM events WHERE id NOT IN "
            "(SELECT id FROM events ORDER BY ts DESC LIMIT 1000)"
        )
        await db.commit()
        return True
    except Exception as e:
        log.error("save_event: %s", e)
        return False

async def load_events(limit: int = 60) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    try:
        async with db.execute(
            "SELECT * FROM events ORDER BY ts DESC LIMIT ?", (limit,)
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception:
        return []

# ─────────────────────────────────────────────────────────
#  METRIC SNAPSHOTS
# ─────────────────────────────────────────────────────────
_last_snapshot_ts = 0.0
_last_device_snapshot_ts: dict[str, float] = {}
_startup_ts = __import__("time").time()
STARTUP_GRACE_S = 300
DEFAULT_SNAPSHOT_RETENTION_DAYS = 30


def snapshot_retention_days() -> int:
    """Return the bounded raw telemetry retention configured for this host."""
    raw_days = os.environ.get(
        "METRIC_SNAPSHOT_RETENTION_DAYS",
        str(DEFAULT_SNAPSHOT_RETENTION_DAYS),
    )
    try:
        days = int(raw_days)
    except ValueError:
        log.warning(
            "Invalid METRIC_SNAPSHOT_RETENTION_DAYS=%r; using default %d",
            raw_days,
            DEFAULT_SNAPSHOT_RETENTION_DAYS,
        )
        days = DEFAULT_SNAPSHOT_RETENTION_DAYS
    return max(1, min(days, 3650))

async def maybe_save_snapshot(
    metrics: dict,
    interval_s: int = 10,
    device_id: str | None = None,
) -> bool:
    global _last_snapshot_ts
    now = time.time()
    if device_id is None and now - _startup_ts < STARTUP_GRACE_S:
        return False
    last_snapshot_ts = (
        _last_snapshot_ts
        if device_id is None
        else _last_device_snapshot_ts.get(device_id, 0.0)
    )
    if now - last_snapshot_ts < interval_s:
        return False
    if device_id is None:
        _last_snapshot_ts = now
    else:
        _last_device_snapshot_ts[device_id] = now
    db = await get_db()
    if not db:
        return False
    try:
        numeric_metrics = {
            "cpu": float(metrics.get("cpu_percent", 0) or 0),
            "mem": float(metrics.get("memory", 0) or 0),
            "disk": float(metrics.get("disk_percent", 0) or 0),
            "net": float(metrics.get("network_percent", 0) or 0),
            "anomaly": float(metrics.get("anomaly_score", 0) or 0),
            "health": float(metrics.get("health_score", 100) or 100),
        }
        await db.execute(
            "INSERT INTO metric_snapshots "
            "(device_id,cpu,mem,disk,net,anomaly,health,ensemble,ts) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (
                device_id,
                numeric_metrics["cpu"],
                numeric_metrics["mem"],
                numeric_metrics["disk"],
                numeric_metrics["net"],
                numeric_metrics["anomaly"],
                numeric_metrics["health"],
                numeric_metrics["anomaly"],
                now,
            )
        )
        await db.commit()
        bucket_ts = int(now // 3600) * 3600
        rollup_device_id = device_id or ""
        await db.execute(
            """
            INSERT INTO metric_snapshot_hourly (
                device_id, bucket_ts, samples, cpu_avg, mem_avg,
                disk_avg, net_avg, anomaly_avg, health_avg
            ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(device_id, bucket_ts) DO UPDATE SET
                cpu_avg = (
                    metric_snapshot_hourly.cpu_avg
                    * metric_snapshot_hourly.samples + excluded.cpu_avg
                ) / (metric_snapshot_hourly.samples + 1),
                mem_avg = (
                    metric_snapshot_hourly.mem_avg
                    * metric_snapshot_hourly.samples + excluded.mem_avg
                ) / (metric_snapshot_hourly.samples + 1),
                disk_avg = (
                    metric_snapshot_hourly.disk_avg
                    * metric_snapshot_hourly.samples + excluded.disk_avg
                ) / (metric_snapshot_hourly.samples + 1),
                net_avg = (
                    metric_snapshot_hourly.net_avg
                    * metric_snapshot_hourly.samples + excluded.net_avg
                ) / (metric_snapshot_hourly.samples + 1),
                anomaly_avg = (
                    metric_snapshot_hourly.anomaly_avg
                    * metric_snapshot_hourly.samples + excluded.anomaly_avg
                ) / (metric_snapshot_hourly.samples + 1),
                health_avg = (
                    metric_snapshot_hourly.health_avg
                    * metric_snapshot_hourly.samples + excluded.health_avg
                ) / (metric_snapshot_hourly.samples + 1),
                samples = metric_snapshot_hourly.samples + 1
            """,
            (
                rollup_device_id,
                bucket_ts,
                numeric_metrics["cpu"],
                numeric_metrics["mem"],
                numeric_metrics["disk"],
                numeric_metrics["net"],
                numeric_metrics["anomaly"],
                numeric_metrics["health"],
            ),
        )
        await db.execute(
            "DELETE FROM metric_snapshots WHERE ts < ?",
            (now - snapshot_retention_days() * 86400,),
        )
        await db.execute(
            "DELETE FROM metric_snapshot_hourly WHERE bucket_ts < ?",
            (now - snapshot_retention_days() * 86400,),
        )
        await db.commit()
        return True
    except Exception as e:
        log.error("save_snapshot: %s", e)
        return False

async def load_snapshots(
    hours: float = 1.0,
    device_ids: set[str] | None = None,
) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    if device_ids is not None and not device_ids:
        return []
    try:
        since = time.time() - hours * 3600
        query = "SELECT * FROM metric_snapshots WHERE ts > ?"
        params: list[object] = [since]
        if device_ids is not None:
            placeholders = ",".join("?" for _ in device_ids)
            query += f" AND device_id IN ({placeholders})"
            params.extend(sorted(device_ids))
        query += " ORDER BY ts ASC"
        async with db.execute(query, params) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception:
        return []


async def load_snapshot_rollups(
    hours: float = 24.0,
    device_ids: set[str] | None = None,
) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    if device_ids is not None and not device_ids:
        return []
    try:
        since = int(time.time() - hours * 3600)
        query = """
            SELECT
                NULLIF(device_id, '') AS device_id,
                bucket_ts,
                samples,
                cpu_avg,
                mem_avg,
                disk_avg,
                net_avg,
                anomaly_avg,
                health_avg
            FROM metric_snapshot_hourly
            WHERE bucket_ts > ?
        """
        params: list[object] = [since]
        if device_ids is not None:
            placeholders = ",".join("?" for _ in device_ids)
            query += f" AND device_id IN ({placeholders})"
            params.extend(sorted(device_ids))
        query += " ORDER BY bucket_ts ASC"
        async with db.execute(query, params) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception as e:
        log.error("load_snapshot_rollups: %s", e)
        return []

# ─────────────────────────────────────────────────────────
#  INCIDENT / PREDICTION GROUND TRUTH
# ─────────────────────────────────────────────────────────

async def save_incident(incident: dict) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute("""
            INSERT OR REPLACE INTO incidents (
                incident_id, device_id, failure_type, severity, status,
                started_at, detected_at, predicted_at, occurred_at,
                resolved_at, root_cause, evidence, metadata
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            incident.get("incident_id"),
            incident.get("device_id"),
            incident.get("failure_type"),
            incident.get("severity"),
            incident.get("status", "open"),
            incident.get("started_at"),
            incident.get("detected_at"),
            incident.get("predicted_at"),
            incident.get("occurred_at"),
            incident.get("resolved_at"),
            json.dumps(incident.get("root_cause")) if isinstance(incident.get("root_cause"), (dict, list)) else incident.get("root_cause"),
            json.dumps(incident.get("evidence")) if isinstance(incident.get("evidence"), (dict, list)) else incident.get("evidence"),
            json.dumps(incident.get("metadata")) if isinstance(incident.get("metadata"), (dict, list)) else incident.get("metadata"),
        ))
        await db.commit()
        return True
    except Exception as e:
        log.error("save_incident: %s", e)
        return False


async def save_prediction(prediction: dict) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute("""
            INSERT OR REPLACE INTO predictions (
                prediction_id, device_id, failure_type, created_at,
                expected_at, confidence, risk_score, lead_time_seconds,
                status, evidence, model_version, acknowledged
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            prediction.get("prediction_id"),
            prediction.get("device_id"),
            prediction.get("failure_type"),
            prediction.get("created_at", time.time()),
            prediction.get("expected_at"),
            prediction.get("confidence"),
            prediction.get("risk_score"),
            prediction.get("lead_time_seconds"),
            prediction.get("status", "active"),
            json.dumps(prediction.get("evidence")) if isinstance(prediction.get("evidence"), (dict, list)) else prediction.get("evidence"),
            prediction.get("model_version"),
            int(bool(prediction.get("acknowledged", False))),
        ))
        await db.commit()
        return True
    except Exception as e:
        log.error("save_prediction: %s", e)
        return False


async def save_prediction_outcome(outcome: dict) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute("""
            INSERT INTO prediction_outcomes (
                prediction_id, incident_id, outcome, lead_time_seconds,
                false_positive, false_negative, prevented, validated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(prediction_id) DO NOTHING
        """, (
            outcome.get("prediction_id"),
            outcome.get("incident_id"),
            outcome.get("outcome"),
            outcome.get("lead_time_seconds"),
            int(bool(outcome.get("false_positive", False))),
            int(bool(outcome.get("false_negative", False))),
            int(bool(outcome.get("prevented", False))),
            outcome.get("validated_at", time.time()),
        ))
        await db.commit()
        return True
    except Exception as e:
        log.error("save_prediction_outcome: %s", e)
        return False


async def save_prediction_action(action: dict) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        await db.execute("""
            INSERT OR REPLACE INTO prediction_actions (
                execution_id, prediction_id, action_id, status, started_at,
                completed_at, verified_at, rolled_back_at, result,
                verification, metadata
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            action.get("execution_id"),
            action.get("prediction_id"),
            action.get("action_id"),
            action.get("status", "started"),
            action.get("started_at", time.time()),
            action.get("completed_at"),
            action.get("verified_at"),
            action.get("rolled_back_at"),
            json.dumps(action.get("result")) if isinstance(action.get("result"), (dict, list)) else action.get("result"),
            json.dumps(action.get("verification")) if isinstance(action.get("verification"), (dict, list)) else action.get("verification"),
            json.dumps(action.get("metadata")) if isinstance(action.get("metadata"), (dict, list)) else action.get("metadata"),
        ))
        await db.commit()
        return True
    except Exception as e:
        log.error("save_prediction_action: %s", e)
        return False


async def load_prediction_action(execution_id: str) -> dict | None:
    db = await get_db()
    if not db:
        return None
    try:
        async with db.execute(
            "SELECT * FROM prediction_actions WHERE execution_id = ?",
            (execution_id,),
        ) as cur:
            row = await cur.fetchone()
        return dict(row) if row else None
    except Exception as e:
        log.error("load_prediction_action: %s", e)
        return None


async def record_recovery_samples_for_device(
    device_id: str,
    risk_score: float,
    observed_at: float | None = None,
) -> int:
    db = await get_db()
    if not db:
        return 0
    try:
        async with db.execute(
            """
            SELECT pa.*
            FROM prediction_actions pa
            INNER JOIN predictions p
                ON p.prediction_id = pa.prediction_id
            WHERE p.device_id = ?
              AND pa.status IN ('completed', 'failed')
              AND pa.verified_at IS NULL
              AND pa.rolled_back_at IS NULL
            """,
            (device_id,),
        ) as cur:
            actions = [dict(row) for row in await cur.fetchall()]

        timestamp = observed_at or time.time()
        updated = 0
        for action in actions:
            metadata = action.get("metadata")
            if isinstance(metadata, str):
                try:
                    metadata = json.loads(metadata)
                except json.JSONDecodeError:
                    metadata = {}
            metadata = metadata if isinstance(metadata, dict) else {}
            samples = metadata.get("recovery_samples")
            samples = samples if isinstance(samples, list) else []
            samples.append({
                "risk_score": max(0.0, min(1.0, float(risk_score))),
                "observed_at": timestamp,
                "source": "device_telemetry",
            })
            metadata["recovery_samples"] = samples[-60:]
            await db.execute(
                """
                UPDATE prediction_actions
                SET metadata = ?
                WHERE execution_id = ?
                """,
                (json.dumps(metadata), action["execution_id"]),
            )
            updated += 1
        if updated:
            await db.commit()
        return updated
    except (TypeError, ValueError, OSError, json.JSONDecodeError) as e:
        log.error("record_recovery_samples_for_device: %s", e)
        return 0


async def mark_prediction_resolved(prediction_id: str) -> bool:
    db = await get_db()
    if not db:
        return False
    try:
        cursor = await db.execute(
            """
            UPDATE predictions
            SET status = 'resolved'
            WHERE prediction_id = ? AND status = 'active'
            """,
            (prediction_id,),
        )
        await db.commit()
        return cursor.rowcount > 0
    except Exception as e:
        log.error("mark_prediction_resolved: %s", e)
        return False


async def load_active_predictions() -> list[dict]:
    db = await get_db()
    if not db:
        return []
    try:
        async with db.execute("""
            SELECT * FROM predictions
            WHERE status = 'active'
            ORDER BY created_at DESC
        """) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception as e:
        log.error("load_active_predictions: %s", e)
        return []


async def load_incidents(
    limit: int = 100,
    device_ids: set[str] | None = None,
) -> list[dict]:
    db = await get_db()
    if not db:
        return []
    try:
        query = "SELECT * FROM incidents"
        params: list[object] = []
        if device_ids is not None:
            if not device_ids:
                return []
            placeholders = ",".join("?" for _ in device_ids)
            query += f" WHERE device_id IN ({placeholders})"
            params.extend(sorted(device_ids))
        query += " ORDER BY occurred_at DESC LIMIT ?"
        params.append(limit)
        async with db.execute(query, params) as cur:
            return [dict(r) for r in await cur.fetchall()]
    except Exception as e:
        log.error("load_incidents: %s", e)
        return []


async def load_incident(
    incident_id: str,
    device_ids: set[str] | None = None,
) -> dict | None:
    db = await get_db()
    if not db:
        return None
    try:
        query = "SELECT * FROM incidents WHERE incident_id = ?"
        params: list[object] = [incident_id]
        if device_ids is not None:
            if not device_ids:
                return None
            placeholders = ",".join("?" for _ in device_ids)
            query += f" AND device_id IN ({placeholders})"
            params.extend(sorted(device_ids))
        query += " LIMIT 1"
        async with db.execute(query, params) as cur:
            row = await cur.fetchone()
        return dict(row) if row else None
    except Exception as e:
        log.error("load_incident: %s", e)
        return None


async def update_incident_workflow(
    incident_id: str,
    *,
    status: str | None = None,
    assignee: str | None = None,
    note: str | None = None,
    device_ids: set[str] | None = None,
) -> dict | None:
    db = await get_db()
    if not db:
        return None
    try:
        incident = await load_incident(incident_id, device_ids=device_ids)
        if not incident:
            return None

        metadata = incident.get("metadata")
        if isinstance(metadata, str):
            try:
                metadata = json.loads(metadata)
            except json.JSONDecodeError:
                metadata = {}
        metadata = metadata if isinstance(metadata, dict) else {}
        workflow = metadata.get("workflow")
        workflow = workflow if isinstance(workflow, dict) else {}

        if status is not None:
            workflow["status"] = status
        if assignee is not None:
            workflow["assignee"] = assignee.strip()
        if note is not None:
            notes = workflow.get("notes")
            notes = notes if isinstance(notes, list) else []
            notes.append({"text": note.strip(), "created_at": time.time()})
            workflow["notes"] = notes[-50:]

        metadata["workflow"] = workflow
        resolved_at = time.time() if status == "resolved" else (
            None if status in {"open", "investigating"} else incident.get("resolved_at")
        )
        next_status = status or incident.get("status") or "open"

        await db.execute(
            """
            UPDATE incidents
            SET status = ?, resolved_at = ?, metadata = ?
            WHERE incident_id = ?
            """,
            (next_status, resolved_at, json.dumps(metadata), incident_id),
        )
        await db.commit()
        return await load_incident(incident_id, device_ids=device_ids)
    except Exception as e:
        log.error("update_incident_workflow: %s", e)
        return None


async def load_prediction_accuracy() -> dict:
    db = await get_db()
    if not db:
        return {
            "available": False,
            "resolved_predictions": 0,
            "active_predictions": 0,
        }
    try:
        expiry_cutoff = time.time()
        async with db.execute(
            """
            SELECT prediction_id, expected_at
            FROM predictions
            WHERE status = 'active'
              AND expected_at IS NOT NULL
              AND expected_at < ?
            """,
            (expiry_cutoff,),
        ) as cur:
            expired = await cur.fetchall()
        for prediction in expired:
            await db.execute(
                """
                UPDATE predictions
                SET status = 'expired'
                WHERE prediction_id = ? AND status = 'active'
                """,
                (prediction["prediction_id"],),
            )
            await db.execute(
                """
                INSERT INTO prediction_outcomes (
                    prediction_id, outcome, false_positive,
                    false_negative, prevented, validated_at
                ) VALUES (?, 'unobserved', 0, 1, 0, ?)
                ON CONFLICT(prediction_id) DO NOTHING
                """,
                (prediction["prediction_id"], expiry_cutoff),
            )
        if expired:
            await db.commit()

        async with db.execute(
            """
            SELECT
                COUNT(*) AS resolved_predictions,
                COALESCE(SUM(CASE WHEN outcome = 'correct' THEN 1 ELSE 0 END), 0)
                    AS correct_predictions,
                COALESCE(SUM(CASE WHEN outcome = 'incorrect' THEN 1 ELSE 0 END), 0)
                    AS incorrect_predictions,
                COALESCE(SUM(false_positive), 0) AS false_positives,
                COALESCE(SUM(false_negative), 0) AS false_negatives,
                COALESCE(SUM(prevented), 0) AS prevented_predictions,
                AVG(lead_time_seconds) AS average_lead_time_seconds
            FROM prediction_outcomes
            """
        ) as cur:
            outcomes = dict(await cur.fetchone())
        async with db.execute(
            "SELECT COUNT(*) AS active_predictions "
            "FROM predictions WHERE status = 'active'"
        ) as cur:
            active_predictions = int((await cur.fetchone())["active_predictions"])
        baseline_threshold = 0.8
        async with db.execute(
            """
            SELECT
                COALESCE(SUM(CASE
                    WHEN p.risk_score >= ? AND o.outcome IN ('correct', 'prevented')
                    THEN 1 ELSE 0 END), 0) AS true_positives,
                COALESCE(SUM(CASE
                    WHEN p.risk_score >= ? AND o.outcome = 'incorrect'
                    THEN 1 ELSE 0 END), 0) AS false_positives,
                COALESCE(SUM(CASE
                    WHEN p.risk_score < ? AND o.outcome IN ('correct', 'prevented')
                    THEN 1 ELSE 0 END), 0) AS false_negatives
            FROM predictions p
            INNER JOIN prediction_outcomes o
                ON o.prediction_id = p.prediction_id
            """,
            (baseline_threshold, baseline_threshold, baseline_threshold),
        ) as cur:
            baseline = dict(await cur.fetchone())
        async with db.execute(
            """
            SELECT p.confidence, o.outcome
            FROM predictions p
            INNER JOIN prediction_outcomes o
                ON o.prediction_id = p.prediction_id
            WHERE p.confidence IS NOT NULL
            """
        ) as cur:
            calibration_rows = await cur.fetchall()

        resolved = int(outcomes["resolved_predictions"] or 0)
        correct = int(outcomes["correct_predictions"] or 0)
        baseline_tp = int(baseline["true_positives"] or 0)
        baseline_fp = int(baseline["false_positives"] or 0)
        baseline_fn = int(baseline["false_negatives"] or 0)
        calibration_buckets = []
        for bucket in range(5):
            rows = [
                row for row in calibration_rows
                if bucket / 5 <= float(row["confidence"])
                and (
                    float(row["confidence"]) < (bucket + 1) / 5
                    or bucket == 4
                )
            ]
            if not rows:
                continue
            observed = sum(
                row["outcome"] in {"correct", "prevented"} for row in rows
            ) / len(rows)
            predicted = sum(float(row["confidence"]) for row in rows) / len(rows)
            calibration_buckets.append({
                "range": f"{bucket * 20}-{(bucket + 1) * 20}%",
                "samples": len(rows),
                "predicted_confidence": round(predicted, 4),
                "observed_success_rate": round(observed, 4),
                "calibration_error": round(abs(predicted - observed), 4),
            })
        return {
            "available": True,
            "resolved_predictions": resolved,
            "active_predictions": active_predictions,
            "correct_predictions": correct,
            "incorrect_predictions": int(outcomes["incorrect_predictions"] or 0),
            "false_positives": int(outcomes["false_positives"] or 0),
            "false_negatives": int(outcomes["false_negatives"] or 0),
            "prevented_predictions": int(outcomes["prevented_predictions"] or 0),
            "prevention_rate": (
                round(int(outcomes["prevented_predictions"] or 0) / resolved, 4)
                if resolved
                else None
            ),
            "false_positive_rate": (
                round(int(outcomes["false_positives"] or 0) / resolved, 4)
                if resolved
                else None
            ),
            "false_negative_rate": (
                round(int(outcomes["false_negatives"] or 0) / resolved, 4)
                if resolved
                else None
            ),
            "accuracy": round(correct / resolved, 4) if resolved else None,
            "average_lead_time_seconds": (
                round(float(outcomes["average_lead_time_seconds"]), 1)
                if outcomes["average_lead_time_seconds"] is not None
                else None
            ),
            "baseline": {
                "name": "static_risk_threshold",
                "threshold": baseline_threshold,
                "true_positives": baseline_tp,
                "false_positives": baseline_fp,
                "false_negatives": baseline_fn,
                "precision": (
                    round(baseline_tp / (baseline_tp + baseline_fp), 4)
                    if baseline_tp + baseline_fp
                    else None
                ),
                "recall": (
                    round(baseline_tp / (baseline_tp + baseline_fn), 4)
                    if baseline_tp + baseline_fn
                    else None
                ),
            },
            "calibration": calibration_buckets,
        }
    except Exception as e:
        log.error("load_prediction_accuracy: %s", e)
        return {
            "available": False,
            "resolved_predictions": 0,
            "active_predictions": 0,
        }

# ─────────────────────────────────────────────────────────
#  DB info — never raises, always returns a dict
# ─────────────────────────────────────────────────────────
async def db_info() -> dict:
    if not SQLITE_OK:
        return {"available": False, "reason": "aiosqlite not installed", "alerts": 0}
    try:
        db = await get_db()
        if not db:
            return {"available": False, "reason": f"Could not open {DB_PATH}", "alerts": 0}
        async with db.execute("SELECT COUNT(*) as n FROM alerts") as c:
            alerts = (await c.fetchone())["n"]
        async with db.execute(
            "SELECT COUNT(*) as n FROM alerts WHERE resolved_at IS NULL AND lifecycle_version = 2"
        ) as c:
            active_alerts = (await c.fetchone())["n"]
        async with db.execute("SELECT COUNT(*) as n FROM interventions") as c:
            ivs = (await c.fetchone())["n"]
        async with db.execute("SELECT COUNT(*) as n FROM events")           as c: evts  = (await c.fetchone())["n"]
        async with db.execute("SELECT COUNT(*) as n FROM metric_snapshots") as c: snaps = (await c.fetchone())["n"]
        size_bytes = os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0
        return {
            "available":     True,
            "path":          DB_PATH,
            "size_bytes":    size_bytes,
            "alerts":        alerts,
            "active_alerts":  active_alerts,
            "interventions": ivs,
            "events":        evts,
            "snapshots":     snaps,
        }
    except Exception as e:
        return {"available": False, "reason": str(e), "alerts": 0}

import json

import pytest

from backend.core.learning_engine import LearningEngine
from backend.core.storage import db


@pytest.mark.asyncio
async def test_prediction_action_recovery_learning_loop(tmp_path, monkeypatch):
    database_path = tmp_path / "closed-loop.db"
    monkeypatch.setattr(db, "DB_PATH", str(database_path))
    await db.close_db()

    learning_module = __import__(
        "backend.core.learning_engine",
        fromlist=["HISTORY_FILE"],
    )
    monkeypatch.setattr(
        learning_module,
        "HISTORY_FILE",
        tmp_path / "learning" / "learning.json",
    )
    monkeypatch.setattr(
        learning_module,
        "WEIGHTS_FILE",
        tmp_path / "learning" / "weights.json",
    )
    monkeypatch.setattr(
        learning_module,
        "STATS_FILE",
        tmp_path / "learning" / "stats.json",
    )

    prediction_id = "pred_closed_loop"
    await db.save_prediction({
        "prediction_id": prediction_id,
        "device_id": "device-1",
        "failure_type": "disk_pressure",
        "created_at": 100.0,
        "expected_at": 500.0,
        "confidence": 0.9,
        "risk_score": 0.9,
        "status": "active",
    })
    await db.save_prediction_action({
        "execution_id": "exec_closed_loop",
        "prediction_id": prediction_id,
        "action_id": "clear_temp",
        "status": "completed",
        "started_at": 110.0,
        "metadata": {"pre_action_risk": 0.9},
    })

    for risk in (0.6, 0.45, 0.35):
        assert await db.record_recovery_samples_for_device(
            "device-1",
            risk,
            observed_at=120.0 + risk,
        ) == 1

    action = await db.load_prediction_action("exec_closed_loop")
    metadata = json.loads(action["metadata"])
    samples = metadata["recovery_samples"]
    assert len(samples) == 3
    assert all(sample["source"] == "device_telemetry" for sample in samples)

    assert await db.save_prediction_outcome({
        "prediction_id": prediction_id,
        "outcome": "prevented",
        "prevented": True,
        "false_positive": False,
        "false_negative": False,
    })
    assert await db.mark_prediction_resolved(prediction_id)

    engine = LearningEngine("workspace-closed-loop")
    engine.record_outcome(
        "clear_temp",
        {"status": "success", "verified": True},
        trusted=True,
    )

    connection = await db.get_db()
    async with connection.execute(
        "SELECT status FROM predictions WHERE prediction_id = ?",
        (prediction_id,),
    ) as cursor:
        assert (await cursor.fetchone())["status"] == "resolved"

    assert engine.get_action_stats("clear_temp")["successes"] == 1
    await db.close_db()

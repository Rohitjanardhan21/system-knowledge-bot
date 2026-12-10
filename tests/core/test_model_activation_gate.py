from backend.core.storage.model_registry import ModelVersionRegistry


def test_activation_gate_rejects_regressed_candidate(tmp_path):
    registry = ModelVersionRegistry(str(tmp_path))
    first = registry.save_version(
        "ensemble",
        {"version": 1},
        {"ensemble_score": 0.2, "lstm_loss": 0.2},
    )
    registry.activate("ensemble", first.version_id)
    second = registry.save_version(
        "ensemble",
        {"version": 2},
        {"ensemble_score": 0.5, "lstm_loss": 0.5},
    )

    evaluation = registry.evaluate_activation("ensemble", second.version_id)

    assert evaluation["eligible"] is False
    assert evaluation["reason"] == "candidate_regressed"


def test_activation_gate_accepts_candidate_within_tolerance(tmp_path):
    registry = ModelVersionRegistry(str(tmp_path))
    first = registry.save_version(
        "ensemble",
        {"version": 1},
        {"ensemble_score": 0.2, "lstm_loss": 0.2},
    )
    registry.activate("ensemble", first.version_id)
    second = registry.save_version(
        "ensemble",
        {"version": 2},
        {"ensemble_score": 0.205, "lstm_loss": 0.205},
    )

    evaluation = registry.evaluate_activation("ensemble", second.version_id)

    assert evaluation["eligible"] is True
    assert evaluation["checks_total"] == 2

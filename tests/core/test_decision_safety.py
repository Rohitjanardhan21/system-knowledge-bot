from backend.core.actions.action_executor import ACTIONS, AUTONOMOUS_ALLOWED_ACTIONS
import backend.decision_engine_v2 as decision_engine_v2
from backend.decision_engine_v2 import DecisionEngineV2


def test_unallowlisted_executable_action_cannot_auto_execute():
    engine = DecisionEngineV2.__new__(DecisionEngineV2)

    action = next(
        action_id
        for action_id in ACTIONS
        if action_id not in AUTONOMOUS_ALLOWED_ACTIONS
    )

    decision = engine._build_decision(
        "test decision",
        action,
        risk="HIGH",
        confidence=0.9,
        auto_execute=True,
    )

    assert action not in AUTONOMOUS_ALLOWED_ACTIONS
    assert decision["executable"] is True
    assert decision["auto_execute"] is False
    assert decision["requires_confirmation"] is True


def test_non_executable_action_requires_confirmation():
    engine = DecisionEngineV2.__new__(DecisionEngineV2)

    decision = engine._build_decision(
        "advisory decision",
        "observe",
        risk="MEDIUM",
        confidence=0.8,
        auto_execute=True,
    )

    assert decision["executable"] is False
    assert decision["auto_execute"] is False
    assert decision["requires_confirmation"] is True


def test_auto_execute_false_remains_false_for_allowed_action():
    engine = DecisionEngineV2.__new__(DecisionEngineV2)

    if not AUTONOMOUS_ALLOWED_ACTIONS:
        return

    action = next(iter(AUTONOMOUS_ALLOWED_ACTIONS))

    decision = engine._build_decision(
        "manual decision",
        action,
        risk="LOW",
        confidence=0.7,
        auto_execute=False,
    )

    assert decision["auto_execute"] is False
    assert decision["requires_confirmation"] is True


def test_process_kill_is_never_auto_executable():
    engine = DecisionEngineV2.__new__(DecisionEngineV2)

    for action in ("kill_process", "kill_high_cpu_process"):
        decision = engine._build_decision(
            "dangerous decision",
            action,
            risk="HIGH",
            confidence=1.0,
            auto_execute=True,
        )

        assert decision["auto_execute"] is False
        assert decision["requires_confirmation"] is True


def test_stale_evidence_disables_autonomous_execution(monkeypatch):
    engine = DecisionEngineV2.__new__(DecisionEngineV2)
    engine.agent = type(
        "AgentStub",
        (),
        {
            "epsilon": 0.0,
            "encode_state": lambda self, metrics: "state",
            "select_action": lambda self, state: "clear_temp",
        },
    )()
    engine.policy_engine = type(
        "PolicyStub",
        (),
        {"get_best_action": lambda self, state: "clear_temp"},
    )()
    engine.simulator = type(
        "SimulatorStub",
        (),
        {"find_best_action": lambda self, metrics, actions: ("clear_temp", [])},
    )()
    engine.causal_engine = type(
        "CausalStub",
        (),
        {
            "detect": lambda self, metrics, baselines, processes, multimodal: {
                "primary_cause": {
                    "type": "disk_pressure",
                    "recommended_action": "clear_temp",
                },
                "system_risk": 0.9,
            }
        },
    )()
    engine.causal_action_map = {
        "disk_pressure": {"action": "clear_temp", "mode": "remediation"},
    }

    learning = type(
        "LearningStub",
        (),
        {
            "get_action_weight": lambda self, action: 0.9,
            "get_action_stats": lambda self, action: {"weight": 0.9},
        },
    )()
    monkeypatch.setattr(decision_engine_v2, "get_learning_engine", lambda workspace_id: learning)
    monkeypatch.setattr(
        decision_engine_v2,
        "get_system_profile",
        lambda: {"memory": {"total_gb": 8}, "gpu": []},
    )

    result = engine.decide(
        {
            "cpu": 20,
            "memory": 30,
            "disk": 90,
            "collection": {"state": "stale", "sample_age_seconds": 45},
            "temporal": {"data_points": 4},
        },
        {},
    )

    assert result["auto_execute"] is False
    assert result["requires_confirmation"] is True
    assert result["confidence"] <= 0.55
    assert result["evidence_quality"]["autonomous_action_allowed"] is False
    assert result["abstained"] is True
    assert result["uncertainty_reason"]


def test_elevated_drift_requires_confirmation(monkeypatch):
    engine = DecisionEngineV2.__new__(DecisionEngineV2)
    engine.agent = type(
        "AgentStub",
        (),
        {
            "epsilon": 0.0,
            "encode_state": lambda self, metrics: "state",
            "select_action": lambda self, state: "clear_temp",
        },
    )()
    engine.policy_engine = type(
        "PolicyStub", (), {"get_best_action": lambda self, state: "clear_temp"}
    )()
    engine.simulator = type(
        "SimulatorStub",
        (),
        {"find_best_action": lambda self, metrics, actions: ("clear_temp", [])},
    )()
    engine.causal_engine = type(
        "CausalStub",
        (),
        {
            "detect": lambda self, *args, **kwargs: {
                "primary_cause": {
                    "type": "disk_pressure",
                    "recommended_action": "clear_temp",
                },
                "system_risk": 0.9,
            }
        },
    )()
    engine.causal_action_map = {
        "disk_pressure": {"action": "clear_temp", "mode": "remediation"},
    }
    learning = type(
        "LearningStub",
        (),
        {
            "get_action_weight": lambda self, action: 0.9,
            "get_action_stats": lambda self, action: {"weight": 0.9},
        },
    )()
    monkeypatch.setattr(decision_engine_v2, "get_learning_engine", lambda _: learning)
    monkeypatch.setattr(
        decision_engine_v2,
        "get_system_profile",
        lambda: {"memory": {"total_gb": 8}, "gpu": []},
    )

    result = engine.decide(
        {
            "cpu": 20,
            "memory": 30,
            "disk": 90,
            "drift_status": "elevated",
            "drift_score": 0.4,
            "confidence_calibration_error": 0.2,
        },
        {},
    )

    assert result["auto_execute"] is False
    assert result["requires_confirmation"] is True
    assert result["confidence"] <= 0.60
    assert result["evidence_quality"]["drift_status"] == "elevated"
    assert result["evidence_quality"]["confidence_calibration_error"] == 0.2

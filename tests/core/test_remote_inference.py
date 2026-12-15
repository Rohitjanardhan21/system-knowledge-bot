from types import SimpleNamespace

from backend.core.ml.remote_inference import RemoteInferenceManager


class _VaeStub:
    @staticmethod
    def anomaly_score(features):
        return float(features[0])


def test_remote_inference_isolates_same_device_id_by_workspace():
    manager = RemoteInferenceManager(
        SimpleNamespace(
            vae_net=_VaeStub(),
            metrics=SimpleNamespace(model_fitted=False),
        )
    )

    first = manager.score(
        "device-1",
        {"cpu_percent": 90},
        workspace_id="workspace-a",
    )
    second = manager.score(
        "device-1",
        {"cpu_percent": 10},
        workspace_id="workspace-b",
    )

    assert first["model_scope"] == "workspace-a:device-1"
    assert second["model_scope"] == "workspace-b:device-1"
    assert manager.get_state("device-1", "workspace-a")["samples"] == 1
    assert manager.get_state("device-1", "workspace-b")["samples"] == 1


def test_remote_inference_remove_only_removes_requested_scope():
    manager = RemoteInferenceManager(
        SimpleNamespace(
            vae_net=_VaeStub(),
            metrics=SimpleNamespace(model_fitted=False),
        )
    )
    manager.score("device-1", {}, workspace_id="workspace-a")
    manager.score("device-1", {}, workspace_id="workspace-b")

    manager.remove("device-1", workspace_id="workspace-a")

    assert manager.get_state("device-1", "workspace-a")["samples"] == 0
    assert manager.get_state("device-1", "workspace-b")["samples"] == 1


def test_remote_inference_reports_behavior_drift():
    manager = RemoteInferenceManager(
        SimpleNamespace(
            vae_net=_VaeStub(),
            metrics=SimpleNamespace(model_fitted=False),
        )
    )
    manager.score(
        "device-1",
        {"cpu_percent": 5, "memory_percent": 5, "disk_percent": 5},
        workspace_id="workspace-a",
    )

    result = manager.score(
        "device-1",
        {"cpu_percent": 95, "memory_percent": 95, "disk_percent": 95},
        workspace_id="workspace-a",
    )

    assert result["model_version"] == "shared-v1"
    assert result["drift_score"] > 0.25
    assert result["drift_status"] == "elevated"

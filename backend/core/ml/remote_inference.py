"""
CVIS — Remote Device Inference

Inference-only scoring for remote devices.

The neural models are shared from the existing MLEngine, while temporal history and EMA state remain isolated per workspace/device.
"""

import time
from collections import deque
from typing import Dict

import numpy as np

from backend.core.ml.ml_engine import FEAT_DIM, SEQ_LEN, TORCH_OK, SK_OK


class RemoteDeviceState:
    """Runtime inference state belonging to exactly one workspace/device."""

    def __init__(self):
        self.feature_history = deque(maxlen=SEQ_LEN)
        self.if_ema = 0.0
        self.vae_ema = 0.0
        self.lstm_ema = 0.0

        self.samples = 0
        self.last_seen = 0.0
        self.feature_ema = np.zeros(FEAT_DIM, dtype=np.float32)
        self.drift_score = 0.0

        self.if_score = 0.0
        self.vae_score = 0.0
        self.lstm_score = 0.0
        self.ensemble_score = 0.0


class RemoteInferenceManager:
    """
    Scores remote devices using the currently loaded fallback model.

    Important:
    - Does NOT call MLEngine.ingest()
    - Does NOT call MLEngine.score()
    - Does NOT train the shared models
    - Maintains sequence history and EMA independently per workspace/device
    - Never allows one workspace's device ID to reuse another workspace's state
    """

    def __init__(self, engine):
        self.engine = engine
        self.devices: Dict[tuple[str, str], RemoteDeviceState] = {}

    def _state(self, workspace_id: str, device_id: str) -> RemoteDeviceState:
        key = (workspace_id or "global", device_id)
        if key not in self.devices:
            self.devices[key] = RemoteDeviceState()
        return self.devices[key]

    @staticmethod
    def build_feature_vector(metrics: dict) -> np.ndarray:
        """
        Preserve the existing CVIS 5-feature schema:

        [cpu/100, memory/100, disk/100, network/100, anomaly]
        """

        cpu = float(metrics.get("cpu_percent", 0.0))
        mem = float(metrics.get("memory", metrics.get("memory_percent", 0.0)))
        disk = float(metrics.get("disk_percent", 0.0))
        sent_rate = float(metrics.get("network_sent_bytes_per_sec", 0.0))
        recv_rate = float(metrics.get("network_recv_bytes_per_sec", 0.0))
        net = min(100.0, (sent_rate + recv_rate) / 1e7)
        ano = float(metrics.get("anomaly_score", 0.0))

        values = np.array(
            [
                np.clip(cpu / 100.0, 0.0, 1.0),
                np.clip(mem / 100.0, 0.0, 1.0),
                np.clip(disk / 100.0, 0.0, 1.0),
                np.clip(net / 100.0, 0.0, 1.0),
                np.clip(ano, 0.0, 1.0),
            ],
            dtype=np.float32,
        )

        if values.shape != (FEAT_DIM,):
            raise ValueError(
                f"Remote feature vector has shape {values.shape}, "
                f"expected {(FEAT_DIM,)}"
            )

        return values

    def score(
        self,
        device_id: str,
        metrics: dict,
        workspace_id: str = "global",
    ) -> dict:
        state = self._state(workspace_id, device_id)
        feat = self.build_feature_vector(metrics)

        if state.samples:
            state.drift_score = round(
                float(np.mean(np.abs(feat - state.feature_ema))),
                4,
            )
        state.feature_ema = (
            0.2 * feat + 0.8 * state.feature_ema
            if state.samples
            else feat.copy()
        )
        state.feature_history.append(feat.copy())
        state.samples += 1
        state.last_seen = time.time()

        # --------------------------------------------------
        # Isolation Forest
        # --------------------------------------------------
        if SK_OK and getattr(self.engine, "_if_fitted", False):
            arr = self.engine.if_scaler.transform(
                feat.reshape(1, -1)
            )
            raw = float(self.engine.if_model.score_samples(arr)[0])
            if_raw = max(0.0, min(1.0, (-raw - 0.1) * 2.0))
        else:
            if_raw = max(
                0.0,
                min(
                    1.0,
                    feat[0] * 0.4
                    + feat[1] * 0.3
                    + feat[4] * 0.3,
                ),
            )

        # --------------------------------------------------
        # VAE
        # --------------------------------------------------
        vae_raw = float(self.engine.vae_net.anomaly_score(feat))

        # --------------------------------------------------
        # LSTM
        #
        # Use ONLY this device's sequence history.
        # --------------------------------------------------
        lstm_raw = 0.0

        if (
            TORCH_OK
            and len(state.feature_history) >= SEQ_LEN
        ):
            import torch
            import torch.nn.functional as F

            self.engine.lstm_net.eval()

            seq = torch.tensor(
                np.stack(state.feature_history),
                dtype=torch.float32,
            ).unsqueeze(0)

            with torch.no_grad():
                pred, _ = self.engine.lstm_net(seq)

            target = torch.tensor(
                feat,
                dtype=torch.float32,
            )

            err = float(
                F.mse_loss(pred.squeeze(), target)
            )

            lstm_raw = min(1.0, err * 10.0)

        elif len(state.feature_history) >= 2:
            # Not enough temporal context for a meaningful LSTM score.
            lstm_raw = 0.0

        # --------------------------------------------------
        # Per-device EMA
        # --------------------------------------------------
        alpha = 0.3

        state.if_ema = float(
            alpha * if_raw + (1.0 - alpha) * state.if_ema
        )
        state.vae_ema = float(
            alpha * vae_raw + (1.0 - alpha) * state.vae_ema
        )
        state.lstm_ema = float(
            alpha * lstm_raw + (1.0 - alpha) * state.lstm_ema
        )

        ensemble = (
            state.if_ema * 0.40
            + state.vae_ema * 0.35
            + state.lstm_ema * 0.25
        )

        state.if_score = round(state.if_ema, 4)
        state.vae_score = round(state.vae_ema, 4)
        state.lstm_score = round(state.lstm_ema, 4)
        state.ensemble_score = round(ensemble, 4)

        return {
            "if_score": state.if_score,
            "vae_score": state.vae_score,
            "lstm_score": state.lstm_score,
            "ensemble_score": state.ensemble_score,
            "samples": state.samples,
            "sequence_ready": len(state.feature_history) >= SEQ_LEN,
            "model_fitted": bool(
                getattr(self.engine.metrics, "model_fitted", False)
            ),
            "model_scope": f"{workspace_id or 'global'}:{device_id}",
            "model_source": "shared_fallback",
            "model_version": getattr(self.engine, "model_version", "shared-v1"),
            "training_window_samples": getattr(
                self.engine, "training_window_samples", 0
            ),
            "model_trained_at": getattr(self.engine, "model_trained_at", None),
            "drift_score": state.drift_score,
            "drift_status": (
                "elevated" if state.drift_score >= 0.25 else "stable"
            ),
        }

    def get_state(self, device_id: str, workspace_id: str = "global") -> dict:
        state = self.devices.get((workspace_id or "global", device_id))

        if state is None:
            return {
                "samples": 0,
                "sequence_ready": False,
                "if_score": 0.0,
                "vae_score": 0.0,
                "lstm_score": 0.0,
                "ensemble_score": 0.0,
            }

        return {
            "samples": state.samples,
            "sequence_ready": len(state.feature_history) >= SEQ_LEN,
            "if_score": state.if_score,
            "vae_score": state.vae_score,
            "lstm_score": state.lstm_score,
            "ensemble_score": state.ensemble_score,
            "model_scope": f"{workspace_id or 'global'}:{device_id}",
            "model_source": "shared_fallback",
            "model_version": getattr(self.engine, "model_version", "shared-v1"),
            "training_window_samples": getattr(
                self.engine, "training_window_samples", 0
            ),
            "model_trained_at": getattr(self.engine, "model_trained_at", None),
            "drift_score": state.drift_score,
            "drift_status": (
                "elevated" if state.drift_score >= 0.25 else "stable"
            ),
        }

    def remove(self, device_id: str, workspace_id: str = "global"):
        self.devices.pop((workspace_id or "global", device_id), None)

    def quality(self, workspace_id: str = "global") -> dict:
        scope = workspace_id or "global"
        states = [
            state for (state_workspace, _), state in self.devices.items()
            if state_workspace == scope
        ]
        elevated = sum(1 for state in states if state.drift_score >= 0.25)
        return {
            "model_source": "shared_fallback",
            "model_version": getattr(self.engine, "model_version", "shared-v1"),
            "devices": len(states),
            "elevated_drift_devices": elevated,
            "status": "degraded" if elevated else "stable",
        }

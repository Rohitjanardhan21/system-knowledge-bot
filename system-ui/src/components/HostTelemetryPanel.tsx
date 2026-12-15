import { useEffect, useState } from "react";
import { fetchDevices, type ManagedDevice } from "../services/api";

const HOST_DEVICE_PREFIXES = ["host-agent-", "windows-host-"];

function percentage(metrics: Record<string, unknown>, key: string): string {
  const value = metrics[key];
  return typeof value === "number" && Number.isFinite(value)
    ? `${value.toFixed(1)}%`
    : "—";
}

function rate(metrics: Record<string, unknown>, key: string): string {
  const value = metrics[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} MB/s`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)} KB/s`;
  return `${value.toFixed(0)} B/s`;
}

const metricStyle = {
  border: "1px solid rgba(0, 212, 255, 0.16)",
  background: "rgba(0, 212, 255, 0.035)",
  borderRadius: 4,
  padding: "12px 14px",
};

const labelStyle = {
  color: "#7a9bbf",
  fontSize: 10,
  letterSpacing: "0.12em",
  fontFamily: "'Share Tech Mono', monospace",
};

const valueStyle = {
  color: "#ddeeff",
  fontSize: 22,
  marginTop: 6,
  fontFamily: "'Share Tech Mono', monospace",
};

export default function HostTelemetryPanel() {
  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let requestInFlight = false;

    const refresh = async () => {
      if (requestInFlight) return;
      requestInFlight = true;
      try {
        const devices = await fetchDevices();
        if (cancelled) return;
        setDevice(
          devices.find((candidate) =>
            HOST_DEVICE_PREFIXES.some((prefix) => candidate.device_id.startsWith(prefix)),
          ) ?? null,
        );
        setLoadError(false);
      } catch (error) {
        if (!cancelled) {
          console.error("Host telemetry refresh failed:", error);
          setLoadError(true);
        }
      } finally {
        requestInFlight = false;
      }
    };

    void refresh();
    const intervalId = window.setInterval(() => void refresh(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, []);

  const metrics = device?.metrics ?? {};
  const hasMetrics = Object.keys(metrics).length > 0;
  const volumeLabel = device?.os?.toLowerCase() === "windows"
    ? "SYSTEM DRIVE"
    : "ROOT VOLUME";
  const online = device?.status === "online";
  const status = loadError
    ? "UNAVAILABLE"
    : online
      ? "LIVE"
      : hasMetrics
        ? "STALE"
        : "WAITING FOR COLLECTOR";

  return (
    <section
      aria-label="Local host telemetry"
      data-testid="host-telemetry"
      style={{
        marginBottom: 24,
        padding: 18,
        border: "1px solid rgba(0, 212, 255, 0.3)",
        borderRadius: 6,
        background: "rgba(6, 18, 38, 0.82)",
      }}
    >
      <header style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ color: "#00d4ff", fontSize: 12, letterSpacing: "0.16em", margin: 0 }}>
            LOCAL HOST TELEMETRY
          </h2>
          <p style={{ color: "#7a9bbf", fontSize: 11, margin: "6px 0 0" }}>
            Captured on this machine; separate from Docker backend/container metrics.
          </p>
        </div>
        <span
          role={loadError ? "alert" : "status"}
          style={{ ...labelStyle, color: online ? "#00ff9d" : loadError ? "#ff3366" : "#ffaa00" }}
        >
          {status}
        </span>
      </header>

      {device && (
        <p style={{ ...labelStyle, margin: "12px 0 0" }}>
          {device.hostname || device.device_name}
          {device.os ? ` · ${device.os}${device.os_version ? ` ${device.os_version}` : ""}` : ""}
          {device.last_seen_s != null ? ` · LAST SAMPLE ${device.last_seen_s.toFixed(1)}s AGO` : ""}
        </p>
      )}

      {hasMetrics ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginTop: 14 }}>
          <div style={metricStyle}><div style={labelStyle}>CPU</div><div style={valueStyle}>{percentage(metrics, "cpu_percent")}</div></div>
          <div style={metricStyle}><div style={labelStyle}>MEMORY</div><div style={valueStyle}>{percentage(metrics, "memory")}</div></div>
          <div style={metricStyle}><div style={labelStyle}>{volumeLabel}</div><div style={valueStyle}>{percentage(metrics, "disk_percent")}</div></div>
          <div style={metricStyle}>
            <div style={labelStyle}>TOTAL INTERFACE TRAFFIC · UP / DOWN</div>
            <div style={{ ...valueStyle, fontSize: 15 }}>
              {rate(metrics, "network_sent_bytes_per_sec")} / {rate(metrics, "network_recv_bytes_per_sec")}
            </div>
          </div>
        </div>
      ) : (
        <p style={{ color: loadError ? "#ff9aaa" : "#ffaa00", fontSize: 12, margin: "14px 0 0" }}>
          {loadError
            ? "Could not read the host telemetry service. Check the backend connection."
            : "No host samples received. Start host_telemetry_agent.py on this machine to show measured values."}
        </p>
      )}
    </section>
  );
}

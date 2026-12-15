import { useEffect, useState } from "react";
import { fetchDemoOverview, type DemoOverview } from "../services/api";

interface DemoDashboardProps {
  onSignIn: () => void | Promise<void>;
}

const colors = {
  bg: "#050916",
  panel: "rgba(10, 20, 50, 0.72)",
  border: "rgba(0, 212, 255, 0.2)",
  accent: "#00d4ff",
  muted: "#8fa5b5",
  text: "#ddeeff",
};

function metric(value: number, suffix = "%") {
  return `${value.toFixed(1)}${suffix}`;
}

export default function DemoDashboard({ onSignIn }: DemoDashboardProps) {
  const [data, setData] = useState<DemoOverview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetchDemoOverview()
      .then((overview) => {
        if (active) setData(overview);
      })
      .catch((caught: unknown) => {
        console.error("Demo dashboard data could not be loaded:", caught);
        if (active) setError("Demo data could not be loaded. Please try again.");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div style={{ minHeight: "100vh", display: "flex", background: colors.bg, color: colors.text, fontFamily: "system-ui, sans-serif" }}>
      <aside style={{ width: 220, padding: 20, borderRight: `1px solid ${colors.border}`, background: "#070d1d" }}>
        <strong style={{ color: colors.accent }}>CVIS · DEMO</strong>
        <p style={{ color: colors.muted, fontSize: 12, lineHeight: 1.5 }}>
          Explore a sample dashboard. These readings are synthetic.
        </p>
        <button type="button" onClick={() => void onSignIn()} style={{ marginTop: 16 }}>
          SIGN IN FOR YOUR DATA
        </button>
      </aside>

      <main style={{ flex: 1, minWidth: 0, padding: "28px clamp(16px, 4vw, 48px)" }}>
        <header style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          <div>
            <h1 style={{ margin: 0, color: colors.accent }}>Sample system overview</h1>
            <p style={{ color: colors.muted, marginTop: 6 }}>A read-only demo; it never displays a visitor's or server's live telemetry.</p>
          </div>
          <span role="status" style={{ color: "#ffaa00", border: "1px solid #ffaa0080", padding: "8px 10px", fontSize: 12 }}>
            {data?.label ?? "DEMO DATA"}
          </span>
        </header>

        {error && <p role="alert" style={{ color: "#ff9aaa" }}>{error}</p>}
        {!data && !error && <p role="status">Loading demo data…</p>}
        {data && (
          <>
            <p style={{ color: colors.muted, fontSize: 12 }}>Example device: {data.device_name} · {data.status.toUpperCase()}</p>
            <section aria-label="Demo metrics" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 14, marginTop: 24 }}>
              {[
                ["CPU", metric(data.metrics.cpu_percent)],
                ["Memory", metric(data.metrics.memory)],
                ["Disk", metric(data.metrics.disk_percent)],
                ["Network sent", metric(data.metrics.network_sent_bytes_per_sec / 1024, " KB/s")],
              ].map(([label, value]) => (
                <article key={label} style={{ padding: 18, border: `1px solid ${colors.border}`, background: colors.panel, borderRadius: 6 }}>
                  <div style={{ color: colors.muted, fontSize: 12, textTransform: "uppercase" }}>{label}</div>
                  <div style={{ marginTop: 10, fontSize: 28, color: colors.text }}>{value}</div>
                </article>
              ))}
            </section>

            <section aria-label="Demo sample history" style={{ marginTop: 24, padding: 18, border: `1px solid ${colors.border}`, background: colors.panel, borderRadius: 6 }}>
              <h2 style={{ marginTop: 0, fontSize: 16 }}>Sample history</h2>
              <div style={{ display: "flex", alignItems: "end", gap: 12, height: 150 }}>
                {data.history.map((point) => (
                  <div key={point.time} style={{ flex: 1, minWidth: 0, display: "grid", justifyItems: "center", gap: 6 }}>
                    <div
                      title={`CPU ${point.cpu}% · Memory ${point.memory}%`}
                      style={{ width: "100%", height: `${Math.max(8, point.cpu)}%`, background: colors.accent, borderRadius: "3px 3px 0 0" }}
                    />
                    <span style={{ color: colors.muted, fontSize: 10 }}>{point.time}</span>
                  </div>
                ))}
              </div>
              <p style={{ color: colors.muted, fontSize: 11 }}>Illustrative CPU samples only; not measurements from a real machine.</p>
            </section>

            <section aria-label="Demo alerts" style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 16 }}>Example alerts</h2>
              {data.alerts.map((alert) => (
                <p key={alert.message} style={{ padding: 12, borderLeft: "3px solid #00d4ff", background: colors.panel }}>
                  {alert.message}
                </p>
              ))}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

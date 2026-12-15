import { useState } from "react";
import HostTelemetryPanel from "../components/HostTelemetryPanel";
import HostAgentPairingPanel from "../components/HostAgentPairingPanel";

interface PersonalDashboardProps {
  onLogout: () => void | Promise<void>;
  onViewDemo: () => void | Promise<void>;
}

export default function PersonalDashboard({
  onLogout,
  onViewDemo,
}: PersonalDashboardProps) {
  const [showPairing, setShowPairing] = useState(false);

  return (
    <div style={{ minHeight: "100vh", display: "flex", background: "#050916", color: "#ddeeff", fontFamily: "system-ui, sans-serif" }}>
      <aside style={{ width: 220, padding: 20, borderRight: "1px solid rgba(0, 212, 255, 0.2)", background: "#070d1d" }}>
        <strong style={{ color: "#00d4ff" }}>CVIS · MY WORKSPACE</strong>
        <nav aria-label="Workspace navigation" style={{ display: "grid", gap: 10, marginTop: 24 }}>
          <button type="button" onClick={() => setShowPairing(true)}>CONNECT THIS COMPUTER</button>
          <button type="button" onClick={() => void onViewDemo()}>VIEW DEMO</button>
          <button type="button" onClick={() => void onLogout()}>SIGN OUT</button>
        </nav>
      </aside>

      <main style={{ flex: 1, minWidth: 0, padding: "28px clamp(16px, 4vw, 48px)" }}>
        <h1 style={{ marginTop: 0, color: "#00d4ff" }}>Your computer telemetry</h1>
        <p style={{ color: "#8fa5b5", lineHeight: 1.6 }}>
          The browser cannot inspect your computer. Sign in here, pair the
          installed host collector, and this workspace will show only devices
          registered to your account.
        </p>
        <HostTelemetryPanel />
      </main>

      {showPairing && (
        <HostAgentPairingPanel onClose={() => setShowPairing(false)} />
      )}
    </div>
  );
}

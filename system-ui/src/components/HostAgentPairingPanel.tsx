import { useState } from "react";
import { createDevicePairingCode } from "../services/api";
import { API_BASE } from "../services/endpoints";

interface HostAgentPairingPanelProps {
  onClose: () => void;
}

export default function HostAgentPairingPanel({
  onClose,
}: HostAgentPairingPanelProps) {
  const [pairingCode, setPairingCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const createCode = async () => {
    setError("");
    setLoading(true);
    try {
      const result = await createDevicePairingCode();
      setPairingCode(result.pairing_code);
    } catch (caught) {
      console.error("Could not create a host pairing code:", caught);
      setError("Could not create a pairing code. Please sign in again and retry.");
    } finally {
      setLoading(false);
    }
  };

  const backendUrl = API_BASE || window.location.origin;
  const windowsCommand = pairingCode
    ? `py -3.12 host_telemetry_agent.py --backend-url "${backendUrl}" --pair`
    : "";
  const unixCommand = pairingCode
    ? `python3 host_telemetry_agent.py --backend-url "${backendUrl}" --pair`
    : "";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="host-pairing-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1100,
        display: "grid",
        placeItems: "center",
        padding: 20,
        background: "rgba(0,0,0,0.72)",
      }}
    >
      <section
        style={{
          width: "min(620px, 100%)",
          padding: 24,
          border: "1px solid rgba(0, 212, 255, 0.3)",
          borderRadius: 8,
          background: "#071126",
          color: "#ddeeff",
          fontFamily: "'Share Tech Mono', monospace",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div>
            <h2 id="host-pairing-title" style={{ margin: 0, color: "#00d4ff", fontSize: 16 }}>
              Connect your computer
            </h2>
            <p style={{ color: "#9bb2c9", fontSize: 12, lineHeight: 1.6 }}>
              CVIS cannot read your computer directly from the browser. Install
              the host collector, then pair it to this signed-in account.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close pairing">
            ×
          </button>
        </div>

        {error && <p role="alert" style={{ color: "#ff9aaa" }}>{error}</p>}

        {pairingCode ? (
          <div>
            <p style={{ color: "#00ff9d" }}>
              One-time pairing code (expires in 5 minutes)
            </p>
            <code
              style={{
                display: "block",
                overflowWrap: "anywhere",
                padding: 12,
                background: "#050916",
                border: "1px solid rgba(0, 212, 255, 0.2)",
                userSelect: "all",
              }}
            >
              {pairingCode}
            </code>
            <p style={{ color: "#9bb2c9", fontSize: 11, lineHeight: 1.6 }}>
              On the computer you want to monitor, run the downloaded collector
              with the command below, then paste this code into its hidden
              prompt. It is single-use; the resulting device credential is
              stored locally by the collector. The code is not put in shell
              history or process arguments.
            </p>
            <p style={{ color: "#9bb2c9", fontSize: 11, marginBottom: 4 }}>Windows</p>
            <pre
              style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                padding: 12,
                background: "#050916",
                color: "#ddeeff",
                fontSize: 11,
              }}
            >
              {windowsCommand}
            </pre>
            <p style={{ color: "#9bb2c9", fontSize: 11, marginBottom: 4 }}>macOS / Linux</p>
            <pre
              style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                padding: 12,
                background: "#050916",
                color: "#ddeeff",
                fontSize: 11,
              }}
            >
              {unixCommand}
            </pre>
          </div>
        ) : (
          <button type="button" onClick={() => void createCode()} disabled={loading}>
            {loading ? "CREATING CODE…" : "GENERATE ONE-TIME PAIRING CODE"}
          </button>
        )}
      </section>
    </div>
  );
}

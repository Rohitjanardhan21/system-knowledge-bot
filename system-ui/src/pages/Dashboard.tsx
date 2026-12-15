import { lazy, Suspense, useEffect, useState, useRef, useCallback, useMemo, type CSSProperties, type ReactNode } from "react";
import { api, fetchDesktopSettings, fetchCognitivePredictions, fetchPredictionAccuracy, fetchCognitiveIncidents, fetchCognitiveIncidentReplay, fetchAlertProcessSuppressions, acknowledgeCognitivePrediction, resolveCognitivePrediction, updateCognitiveIncidentWorkflow, acknowledgeAlert as acknowledgeHostedAlert, snoozeAlert as snoozeHostedAlert, unsnoozeAlert as unsnoozeHostedAlert, suppressAlertProcess, unsuppressAlertProcess, quitDesktopApp, type CognitivePrediction, type PredictionAccuracy, type CognitiveIncident, type CognitiveIncidentReplay } from "../services/api";
import HostTelemetryPanel from "../components/HostTelemetryPanel";
import {
  AreaChart, Area, CartesianGrid, ResponsiveContainer, RadarChart,
  PolarGrid, PolarAngleAxis, Radar, XAxis, YAxis, Tooltip
} from "recharts";

const ErrorLogAnalyzer = lazy(() => import("../components/ErrorLogAnalyzer"));
const DesktopSettings = lazy(() => import("../components/DesktopSettings"));
const DeviceManagement = lazy(() => import("../components/DeviceManagement"));
const NotificationPreferences = lazy(() => import("../components/NotificationPreferences"));
const SetupWizard = lazy(() => import("../components/SetupWizard"));

/* ── THEME ───────────────────────────────────────────────────── */
const T = {
  bg: "#050916",
  surface: "rgba(10, 20, 50, 0.55)",
  surfaceHover: "rgba(20, 35, 75, 0.7)",
  border: "rgba(0, 212, 255, 0.12)",
  borderActive: "rgba(0, 212, 255, 0.45)",
  accent: "#00d4ff",
  accentGlow: "rgba(0, 212, 255, 0.35)",
  primary: "#4a7fff",
  success: "#00ff9d",
  warning: "#ffaa00",
  danger: "#ff3366",
  text: "#ddeeff",
  textMuted: "#7a9bbf",
  textDim: "#3a5570",
};

const headerActionStyle: CSSProperties = {
  padding: "8px 10px",
  color: T.accent,
  background: "rgba(0, 212, 255, 0.07)",
  border: `1px solid ${T.borderActive}`,
  borderRadius: 4,
  fontSize: 11,
  fontFamily: "'Share Tech Mono', monospace",
  cursor: "pointer",
};

const quitActionStyle: CSSProperties = {
  ...headerActionStyle,
  color: "#ff9aaa",
  background: "rgba(255, 51, 102, 0.1)",
  borderColor: "rgba(255, 51, 102, 0.55)",
};

function downloadCsv(filename: string, rows: Array<Record<string, string | number | null | undefined>>) {
  if (rows.length === 0) return;
  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  const escape = (value: string | number | null | undefined) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [
    columns.map(escape).join(","),
    ...rows.map((row) => columns.map((column) => escape(row[column])).join(",")),
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/* ── KEYFRAMES ────────────────────────────────────────────── */
const STYLES = `
  @keyframes float { 0%,100%{transform:translate(0,0) scale(1);} 50%{transform:translate(20px,-20px) scale(1.05);} }
  @keyframes pulse { 0%,100%{opacity:1;} 50%{opacity:0.5;} }
  @keyframes pulseRing { 0%{transform:scale(0.95);box-shadow:0 0 0 0 rgba(0,212,255,0.5);} 70%{transform:scale(1);box-shadow:0 0 0 20px rgba(0,212,255,0);} 100%{transform:scale(0.95);} }
  @keyframes slideIn { from{opacity:0;transform:translateY(12px);} to{opacity:1;transform:translateY(0);} }
  @keyframes criticalGlow { 0%,100%{box-shadow:0 0 30px rgba(255,51,102,0.3);} 50%{box-shadow:0 0 60px rgba(255,51,102,0.7);} }
  @keyframes criticalPulse { 0%,100%{filter:brightness(1);} 50%{filter:brightness(1.3);} }
  @keyframes scanline { 0%{top:-5%;} 100%{top:105%;} }
  @keyframes orbitDot { 0%{transform:rotate(0deg) translateX(90px) rotate(0deg);} 100%{transform:rotate(360deg) translateX(90px) rotate(-360deg);} }
  @keyframes orbitDot2 { 0%{transform:rotate(120deg) translateX(90px) rotate(-120deg);} 100%{transform:rotate(480deg) translateX(90px) rotate(-480deg);} }
  @keyframes orbitDot3 { 0%{transform:rotate(240deg) translateX(90px) rotate(-240deg);} 100%{transform:rotate(600deg) translateX(90px) rotate(-600deg);} }
  @keyframes warningGlow { 0%,100%{box-shadow:0 0 20px rgba(255,170,0,0.3);} 50%{box-shadow:0 0 50px rgba(255,170,0,0.6);} }
  @keyframes tickerSlide { 0%{transform:translateX(0);} 100%{transform:translateX(-50%);} }
  * { box-sizing: border-box; }
  .cvis-shell { display:flex; min-height:100vh; position:relative; z-index:1; }
  .cvis-sidebar { flex:0 0 220px; height:100vh; position:sticky; top:0; overflow-y:auto; transition: flex-basis 0.2s ease, width 0.2s ease; }
  .cvis-sidebar.is-collapsed { flex-basis:64px; }
  .cvis-main { flex:1; min-width:0; }
  .cvis-header { display:flex; justify-content:space-between; align-items:flex-start; gap:24px; flex-wrap:wrap; }
  .cvis-header-title { flex:1 1 320px; min-width:0; }
  .cvis-header-actions { display:flex; align-items:center; justify-content:flex-end; gap:10px; flex:1 1 520px; flex-wrap:wrap; }
  .cvis-dashboard-grid { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr) 320px; gap:20px; align-items:start; }
  .cvis-sidebar-label { transition: opacity 0.15s ease; }
  .cvis-sidebar.is-collapsed .cvis-sidebar-label { opacity:0; width:0; overflow:hidden; }
  .cvis-sidebar-item { width:100%; display:flex; align-items:center; gap:10px; }
  .cvis-sidebar.is-collapsed .cvis-sidebar-item { justify-content:center; gap:0; padding-left:8px; padding-right:8px; }
  .cvis-sidebar-icon { width:18px; flex:0 0 18px; text-align:center; }
  .cvis-sidebar-close { display:none; }
  .cvis-sidebar-backdrop { display:none; }
  @media (max-width: 760px) {
    .cvis-sidebar { position:fixed; inset:0 auto 0 0; width:240px; height:100vh; z-index:12; transform:translateX(-100%); transition:transform 0.2s ease; }
    .cvis-sidebar.is-open { transform:translateX(0); }
    .cvis-sidebar.is-collapsed { flex-basis:0; }
    .cvis-sidebar.is-collapsed .cvis-sidebar-label { opacity:1; width:auto; overflow:visible; }
    .cvis-sidebar.is-collapsed .cvis-sidebar-item { justify-content:flex-start; gap:10px; padding-left:10px; padding-right:10px; }
    .cvis-sidebar-close { display:block; }
    .cvis-sidebar-backdrop { display:block; position:fixed; inset:0; z-index:11; background:rgba(0,0,0,0.58); backdrop-filter:blur(2px); }
    .cvis-sidebar-toggle { display:block !important; }
    .cvis-main { width:100%; }
    .cvis-header { padding-top:34px; }
    .cvis-header-actions { justify-content:flex-start; }
    .cvis-dashboard-grid { grid-template-columns:1fr !important; }
  }
  @media (min-width: 761px) and (max-width: 1250px) {
    .cvis-dashboard-grid { grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); }
    .cvis-dashboard-grid > :last-child { grid-column:1 / -1; }
  }
  ::-webkit-scrollbar { width: 4px; }
  ::-webkit-scrollbar-track { background: rgba(0,0,0,0.3); }
  ::-webkit-scrollbar-thumb { background: rgba(0,212,255,0.3); border-radius: 2px; }
`;

/* ── CIRCUIT BOARD CANVAS BACKGROUND ─────────────────────── */
interface CircuitBgProps {
  isCritical: boolean;
  isWarning: boolean;
}

interface CircuitTrace {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface CircuitChip {
  cx: number;
  cy: number;
  w: number;
  h: number;
  pins: number;
}

interface CircuitPulse {
  trace: CircuitTrace;
  progress: number;
  speed: number;
  size: number;
  color: string;
}

const CircuitBg = ({ isCritical, isWarning }: CircuitBgProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener("resize", resize);

    const G = 55;
    const cols = Math.ceil(window.innerWidth / G) + 2;
    const rows = Math.ceil(window.innerHeight / G) + 2;

    const generateTraces = () => {
      const traces: CircuitTrace[] = [];
      for (let r = 1; r < rows; r++) {
        if (Math.random() > 0.45) {
          const y = r * G;
          const c1 = Math.floor(Math.random() * (cols - 4));
          const c2 = c1 + Math.floor(Math.random() * 6) + 3;
          traces.push({ x1: c1 * G, y1: y, x2: Math.min(c2 * G, canvas.width), y2: y });
        }
      }
      for (let c = 1; c < cols; c++) {
        if (Math.random() > 0.45) {
          const x = c * G;
          const r1 = Math.floor(Math.random() * (rows - 4));
          const r2 = r1 + Math.floor(Math.random() * 6) + 3;
          traces.push({ x1: x, y1: r1 * G, x2: x, y2: Math.min(r2 * G, canvas.height) });
        }
      }
      return traces;
    };

    const generateChips = () => {
      const chips: CircuitChip[] = [];
      for (let i = 0; i < 8; i++) {
        const cx = Math.floor(Math.random() * (cols - 3) + 1) * G;
        const cy = Math.floor(Math.random() * (rows - 3) + 1) * G;
        const w = (Math.floor(Math.random() * 2) + 2) * G;
        const h = (Math.floor(Math.random() * 2) + 2) * G;
        const pins = Math.floor(Math.random() * 4) + 3;
        chips.push({ cx, cy, w, h, pins });
      }
      return chips;
    };

    const traces = generateTraces();
    const chips = generateChips();

    const pulses: CircuitPulse[] = [];
    const pulseSources = traces.filter((_, i) => i % 3 === 0).slice(0, 20);
    pulseSources.forEach(t => {
      pulses.push({
        trace: t,
        progress: Math.random(),
        speed: 0.0015 + Math.random() * 0.003,
        size: 2.5 + Math.random() * 2,
        color: Math.random() > 0.7 ? "#00ff9d" : "#00d4ff",
      });
    });

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      grad.addColorStop(0, "#050916");
      grad.addColorStop(0.5, "#080e1e");
      grad.addColorStop(1, "#040c18");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (let c = 0; c < cols + 1; c++) {
        for (let r = 0; r < rows + 1; r++) {
          ctx.beginPath();
          ctx.arc(c * G, r * G, 1, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(0, 212, 255, 0.07)";
          ctx.fill();
        }
      }

      chips.forEach(ch => {
        ctx.strokeStyle = "rgba(0, 212, 255, 0.09)";
        ctx.lineWidth = 0.75;
        ctx.setLineDash([]);
        ctx.strokeRect(ch.cx, ch.cy, ch.w, ch.h);
        for (let p = 0; p < ch.pins; p++) {
          const px = ch.cx + ((p + 1) * ch.w) / (ch.pins + 1);
          ctx.beginPath();
          ctx.moveTo(px, ch.cy);
          ctx.lineTo(px, ch.cy - 8);
          ctx.strokeStyle = "rgba(0, 212, 255, 0.08)";
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(px, ch.cy + ch.h);
          ctx.lineTo(px, ch.cy + ch.h + 8);
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(0, 212, 255, 0.06)";
        ctx.font = "8px 'Share Tech Mono', monospace";
        ctx.fillText(`IC${Math.floor(Math.random() * 9000 + 1000)}`, ch.cx + 6, ch.cy + ch.h / 2);
      });

      const traceColor = isCritical
        ? "rgba(255,51,102,0.12)"
        : isWarning
          ? "rgba(255,170,0,0.10)"
          : "rgba(0,212,255,0.09)";

      const padColor = isCritical
        ? "rgba(255,51,102,0.2)"
        : isWarning
          ? "rgba(255,170,0,0.18)"
          : "rgba(0,212,255,0.18)";

      traces.forEach(t => {
        ctx.beginPath();
        ctx.moveTo(t.x1, t.y1);
        ctx.lineTo(t.x2, t.y2);
        ctx.strokeStyle = traceColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.stroke();
        [{ x: t.x1, y: t.y1 }, { x: t.x2, y: t.y2 }].forEach(pt => {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
          ctx.fillStyle = padColor;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
          ctx.strokeStyle = padColor;
          ctx.lineWidth = 0.5;
          ctx.stroke();
        });
      });

      pulses.forEach(p => {
        p.progress += p.speed;
        if (p.progress > 1) p.progress = 0;

        const t = p.trace;
        const x = t.x1 + (t.x2 - t.x1) * p.progress;
        const y = t.y1 + (t.y2 - t.y1) * p.progress;

        const radGrad = ctx.createRadialGradient(x, y, 0, x, y, p.size * 5);
        const pulseColor = isCritical ? "#ff3366" : p.color;
        radGrad.addColorStop(0, pulseColor.replace(")", ", 0.7)").replace("rgb", "rgba"));
        radGrad.addColorStop(1, "transparent");
        ctx.beginPath();
        ctx.arc(x, y, p.size * 5, 0, Math.PI * 2);
        ctx.fillStyle = radGrad;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(x, y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = pulseColor;
        ctx.fill();

        const tx = t.x1 + (t.x2 - t.x1) * Math.max(0, p.progress - 0.06);
        const ty = t.y1 + (t.y2 - t.y1) * Math.max(0, p.progress - 0.06);
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.strokeStyle = pulseColor.includes("#")
          ? pulseColor + "66"
          : pulseColor.replace(")", ", 0.4)").replace("rgb", "rgba");
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });

      ctx.fillStyle = "rgba(0, 0, 0, 0.015)";
      for (let y = 0; y < canvas.height; y += 3) {
        ctx.fillRect(0, y, canvas.width, 1);
      }

      const blobGrad1 = ctx.createRadialGradient(canvas.width * 0.8, canvas.height * 0.15, 0, canvas.width * 0.8, canvas.height * 0.15, 350);
      blobGrad1.addColorStop(0, "rgba(74, 127, 255, 0.07)");
      blobGrad1.addColorStop(1, "transparent");
      ctx.fillStyle = blobGrad1;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const blobGrad2 = ctx.createRadialGradient(canvas.width * 0.1, canvas.height * 0.85, 0, canvas.width * 0.1, canvas.height * 0.85, 280);
      blobGrad2.addColorStop(0, "rgba(0, 212, 255, 0.05)");
      blobGrad2.addColorStop(1, "transparent");
      ctx.fillStyle = blobGrad2;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      animRef.current = requestAnimationFrame(draw);
    };

    draw();
    return () => {
      if (animRef.current !== null) {
        cancelAnimationFrame(animRef.current);
      }
      window.removeEventListener("resize", resize);
    };
  }, [isCritical, isWarning]);

  return (
    <canvas
      ref={canvasRef}
      style={{ position: "fixed", top: 0, left: 0, width: "100%", height: "100%", zIndex: 0, pointerEvents: "none" }}
    />
  );
};

/* ── TICKER BAR ───────────────────────────────────────────── */
interface TickerBarProps {
  history: HistoryPoint[];
  color?: string;
}

const TickerBar = ({ history }: TickerBarProps) => {
  const last = history[history.length - 1] || {};
  const items = history.length > 0
    ? [
        `CPU ${last.cpu.toFixed(1)}%`,
        `MEM ${last.memory.toFixed(1)}%`,
        `DISK I/O ${last.disk.toFixed(1)}%`,
        `NET ${last.network.toFixed(1)}%`,
        `ANOMALY ${last.anomaly.toFixed(2)}`,
        `HEALTH ${last.health.toFixed(1)}%`,
      ]
    : [
        "CPU —",
        "MEM —",
        "DISK I/O —",
        "NET —",
        "ANOMALY —",
        "HEALTH —",
      ];
  const text = items.join("   ·   ");
  return (
    <div style={{
      overflow: "hidden",
      borderTop: `1px solid ${T.border}`,
      borderBottom: `1px solid ${T.border}`,
      background: "rgba(0,0,0,0.3)",
      padding: "5px 0",
      marginBottom: "22px",
      position: "relative",
    }}>
      <div style={{
        display: "inline-block",
        whiteSpace: "nowrap",
        animation: "tickerSlide 20s linear infinite",
        fontSize: "10px",
        fontFamily: "'Share Tech Mono', monospace",
        color: T.textMuted,
        letterSpacing: "0.06em",
      }}>
        {text}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;{text}
      </div>
    </div>
  );
};

/* ── MINI SPARKLINE ───────────────────────────────────────── */
interface SparklineProps {
  data: number[];
  color: string;
  width?: number;
  height?: number;
}

const Sparkline = ({ data, color, width = 80, height = 28 }: SparklineProps) => {
  if (!data || data.length < 2) return null;
  const max = Math.max(...data, 1);
  const min = Math.min(...data);
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = height - ((v - min) / (max - min || 1)) * height;
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg width={width} height={height} style={{ display: "block" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      {(() => {
        const lastPoint = pts.split(" ").pop() ?? "0,0";
        const [lastX, lastY] = lastPoint.split(",");
        return <circle cx={lastX} cy={lastY} r="2.5" fill={color} />;
      })()}
    </svg>
  );
};

/* ── SYSTEM CORE ORB ──────────────────────────────────────── */
interface SystemCoreProps {
  risk: number;
  level: string;
  color: string;
  health: number;
}

const SystemCore = ({ risk, level, color, health }: SystemCoreProps) => {
  const isCritical = level === "CRITICAL";
  const isWarning = level === "WARNING";

  return (
    <div style={{ display: "flex", justifyContent: "center", alignItems: "center", marginBottom: "36px", padding: "16px 0" }}>
      <div style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{
          position: "absolute",
          width: "220px", height: "220px",
          borderRadius: "50%",
          border: `1px solid ${color}30`,
          animation: isCritical ? "criticalPulse 1s infinite" : "none",
        }} />
        <div style={{
          position: "absolute",
          width: "200px", height: "200px",
          borderRadius: "50%",
          border: `1px dashed ${color}25`,
        }}>
          <div style={{ position: "absolute", top: "50%", left: "50%", width: "8px", height: "8px", borderRadius: "50%", background: color, marginLeft: "-4px", marginTop: "-4px", animation: "orbitDot 4s linear infinite", boxShadow: `0 0 8px ${color}` }} />
          <div style={{ position: "absolute", top: "50%", left: "50%", width: "6px", height: "6px", borderRadius: "50%", background: T.success, marginLeft: "-3px", marginTop: "-3px", animation: "orbitDot2 4s linear infinite", boxShadow: `0 0 6px ${T.success}` }} />
          <div style={{ position: "absolute", top: "50%", left: "50%", width: "5px", height: "5px", borderRadius: "50%", background: T.primary, marginLeft: "-2.5px", marginTop: "-2.5px", animation: "orbitDot3 4s linear infinite", boxShadow: `0 0 5px ${T.primary}` }} />
        </div>

        <div style={{
          width: "160px", height: "160px",
          borderRadius: "50%",
          background: `radial-gradient(circle at 38% 38%, ${color}35 0%, ${color}12 40%, transparent 70%)`,
          border: `1.5px solid ${color}60`,
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          backdropFilter: "blur(12px)",
          boxShadow: `0 0 60px ${color}40, inset 0 0 40px ${color}10, 0 0 120px ${color}20`,
          animation: isCritical ? "criticalGlow 1.5s infinite" : isWarning ? "warningGlow 2s infinite" : "pulseRing 3s ease-in-out infinite",
          position: "relative",
          zIndex: 1,
        }}>
          <div style={{
            position: "absolute", width: "130px", height: "130px",
            borderRadius: "50%", border: `1px solid ${color}20`,
          }} />
          <div style={{
            fontSize: "36px", fontWeight: 700, color,
            fontFamily: "'Rajdhani', sans-serif",
            textShadow: `0 0 20px ${color}`,
            lineHeight: 1,
          }}>
            {(risk * 100).toFixed(0)}%
          </div>
          <div style={{ fontSize: "9px", color: T.textMuted, fontFamily: "'Share Tech Mono', monospace", letterSpacing: "0.15em", marginTop: "4px" }}>
            SYSTEM RISK
          </div>
          <div style={{ marginTop: "6px", fontSize: "9px", fontFamily: "'Share Tech Mono', monospace", color, letterSpacing: "0.1em" }}>
            {level}
          </div>
        </div>

        <svg width="200" height="200" style={{ position: "absolute", top: "10px", left: "10px" }}>
          <circle cx="100" cy="100" r="88" fill="none" stroke={`${color}12`} strokeWidth="2" />
          <circle cx="100" cy="100" r="88" fill="none" stroke={color} strokeWidth="2"
            strokeDasharray={`${health * 5.53} 553`}
            strokeDashoffset="138"
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 4px ${color})`, transition: "stroke-dasharray 1s ease" }}
          />
          <text x="100" y="14" textAnchor="middle" fontSize="8" fill={T.textDim} fontFamily="'Share Tech Mono',monospace">
            HEALTH {health.toFixed(0)}%
          </text>
        </svg>
      </div>
    </div>
  );
};

/* ── STATUS BADGE ─────────────────────────────────────────── */
interface StatusBadgeProps {
  level: string;
  color: string;
}

const StatusBadge = ({ level, color }: StatusBadgeProps) => (
  <div style={{
    display: "inline-flex", alignItems: "center", gap: "8px",
    padding: "8px 18px", borderRadius: "4px",
    background: `${color}10`,
    border: `1px solid ${color}80`,
    animation: level === "CRITICAL" ? "criticalGlow 1.5s infinite" : "none",
    fontFamily: "'Rajdhani', sans-serif",
  }}>
    <div style={{ width: "7px", height: "7px", borderRadius: "50%", background: color, boxShadow: `0 0 6px ${color}`, animation: "pulse 1.5s infinite" }} />
    <span style={{ fontSize: "13px", fontWeight: 700, color, letterSpacing: "0.12em" }}>{level}</span>
  </div>
);

/* ── METRIC CARD — enhanced with sparkline ────────────────── */
interface MetricCardProps {
  label: string;
  value: string;
  subtitle: string;
  trend?: number;
  icon: string;
  tooltip: string;
  alert?: boolean;
  sparkData?: number[];
  sparkColor?: string;
}

const MetricCard = ({
  label,
  value,
  subtitle,
  trend,
  icon,
  tooltip,
  alert = false,
  sparkData = [],
  sparkColor = T.accent,
}: MetricCardProps) => {
  const [hovered, setHovered] = useState(false);
  const [tip, setTip] = useState(false);

  return (
    <div
      style={{
        position: "relative",
        backdropFilter: "blur(20px)",
        background: alert ? "rgba(255,51,102,0.06)" : T.surface,
        padding: "18px 20px",
        borderRadius: "6px",
        border: `1px solid ${alert ? T.danger + "50" : T.border}`,
        transition: "all 0.25s cubic-bezier(0.4,0,0.2,1)",
        cursor: "pointer",
        animation: "slideIn 0.5s ease-out",
        transform: hovered ? "translateY(-4px) scale(1.01)" : "none",
        boxShadow: hovered
          ? `0 16px 48px rgba(0,0,0,0.5), 0 0 16px ${alert ? T.danger : T.accent}20`
          : alert ? `0 0 20px ${T.danger}15` : "none",
      }}
      onMouseEnter={() => { setHovered(true); setTip(true); }}
      onMouseLeave={() => { setHovered(false); setTip(false); }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "10px" }}>
        <div style={{ fontSize: "10px", fontWeight: 600, color: T.textMuted, letterSpacing: "0.12em", textTransform: "uppercase", fontFamily: "'Share Tech Mono', monospace" }}>
          {label}
        </div>
        {icon && <div style={{ fontSize: "14px", opacity: 0.45 }}>{icon}</div>}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <div style={{ fontSize: "26px", fontWeight: 700, color: alert ? T.danger : T.text, marginBottom: "3px", fontFamily: "'Rajdhani', sans-serif", letterSpacing: "0.02em", textShadow: alert ? `0 0 12px ${T.danger}` : "none" }}>
            {value}
          </div>
          {subtitle && <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace" }}>{subtitle}</div>}
          {trend !== undefined && (
            <div style={{ marginTop: "4px", fontSize: "11px", color: trend > 0 ? T.success : T.danger, fontWeight: 600 }}>
              {trend > 0 ? "↗" : "↘"} {Math.abs(trend)}%
            </div>
          )}
        </div>
        {sparkData && <Sparkline data={sparkData} color={sparkColor || (alert ? T.danger : T.accent)} />}
      </div>
      {tip && tooltip && (
        <div style={{
          position: "absolute", bottom: "calc(100% + 8px)", left: "50%", transform: "translateX(-50%)",
          background: "rgba(5,9,22,0.98)", border: `1px solid ${T.borderActive}`,
          borderRadius: "4px", padding: "10px 14px", fontSize: "11px", color: T.text,
          whiteSpace: "nowrap", zIndex: 1000, boxShadow: `0 8px 32px rgba(0,0,0,0.5)`,
          backdropFilter: "blur(12px)", animation: "slideIn 0.2s ease-out",
          fontFamily: "'Share Tech Mono', monospace",
        }}>
          {tooltip}
        </div>
      )}
    </div>
  );
};

/* ── SECTION CARD ─────────────────────────────────────────── */
interface SectionProps {
  title: string;
  subtitle: string;
  children: ReactNode;
  alert?: boolean;
  accentColor?: string;
  id?: string;
}

const Section = ({
  title,
  subtitle,
  children,
  alert = false,
  accentColor = T.accent,
  id,
}: SectionProps) => (
  <div id={id} style={{
    backdropFilter: "blur(20px)",
    background: T.surface,
    padding: "22px",
    borderRadius: "6px",
    border: `1px solid ${alert ? T.danger + "50" : accentColor ? accentColor + "20" : T.border}`,
    boxShadow: alert ? `0 0 40px ${T.danger}15, 0 8px 32px rgba(0,0,0,0.3)` : "0 8px 32px rgba(0,0,0,0.2)",
    animation: "slideIn 0.5s ease-out",
    transition: "all 0.3s ease",
  }}>
    <div style={{ marginBottom: "18px" }}>
      <div style={{ fontSize: "11px", fontWeight: 700, color: accentColor || T.accent, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace", marginBottom: "3px", textTransform: "uppercase" }}>
        ▸ {title}
      </div>
      {subtitle && <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace" }}>{subtitle}</div>}
    </div>
    {children}
  </div>
);

/* ── CUSTOM TOOLTIP ───────────────────────────────────────── */
interface ChartTooltipProps {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number | string;
    stroke?: string;
    dataKey?: string;
  }>;
  label?: string | number;
}

const ChartTooltip = ({ active, payload, label }: ChartTooltipProps) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{
      background: "rgba(5,9,22,0.95)", border: `1px solid ${T.borderActive}`,
      borderRadius: "4px", padding: "8px 12px", fontSize: "10px",
      fontFamily: "'Share Tech Mono', monospace", color: T.text,
    }}>
      <div style={{ color: T.textDim, marginBottom: "4px" }}>
        {label != null
          ? new Date(label).toLocaleTimeString("en-US", {
              hour12: false,
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })
          : "--:--:--"}
      </div>
      {payload.map((p, i) => (
        <div key={i} style={{ color: p.stroke, marginBottom: "2px" }}>
          {(p.dataKey ?? p.name ?? "value").toUpperCase()}: {typeof p.value === "number" ? p.value.toFixed(1) : p.value}%
        </div>
      ))}
    </div>
  );
};

/* ── AI COGNITIVE CORE CHAT ───────────────────────────────── */
const AIChat = () => {
  const [messages, setMessages] = useState([
    { role: "assistant", content: "COGNITIVE CORE ONLINE — Systems nominal. I monitor all subsystems in real-time. Query: status | anomaly | predict | recommend | why" }
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const chatRef = useRef<HTMLDivElement | null>(null);

  const sendMessage = useCallback(async () => {
    if (!input.trim() || loading) return;

    const origInput = input.trim();
    setInput("");
    setMessages(prev => [...prev, { role: "user", content: origInput }]);
    setLoading(true);

    try {
      const response = await api.post("/chat", { query: origInput });
      const result = response.data;

      let content = "Analysis unavailable.";

      if (result.mode === "status") {
        content =
          `SYSTEM STATUS: CPU ${result.cpu ?? "—"}% · ` +
          `MEM ${result.memory ?? "—"}% · ` +
          `DISK ${result.disk ?? "—"}%\n` +
          `Decision: ${result.decision ?? "None"}\n` +
          `Root cause: ${formatRootCause(result.root_cause) ?? "Unknown"}`;
      } else if (result.mode === "confirm") {
        content = result.message ?? "The backend requires confirmation before execution.";
      } else if (result.mode === "executed") {
        content = result.message ?? "Action execution completed.";
      } else if (result.mode === "cancelled") {
        content = result.message ?? "Action cancelled.";
      } else if (result.mode === "info") {
        content = result.message ?? "No additional information available.";
      } else if (result.mode === "explain" && result.structured) {
        const structured = result.structured;
        content =
          `SUMMARY: ${structured.summary ?? "—"}\n\n` +
          `ROOT CAUSE: ${formatRootCause(structured.root_cause) ?? "—"}\n\n` +
          `EXPLANATION: ${structured.explanation ?? "—"}\n\n` +
          `RECOMMENDED ACTION: ${structured.recommended_action ?? "—"}\n` +
          `CONFIDENCE: ${
            structured.confidence !== undefined
              ? `${(structured.confidence * 100).toFixed(0)}%`
              : "—"
          }`;
      } else if (result.mode === "fallback") {
        content = result.response ?? "Analysis unavailable.";
      } else if (result.message) {
        content = result.message;
      }

      setMessages(prev => [
        ...prev,
        { role: "assistant", content }
      ]);
    } catch (error) {
      console.error("[AIOps] Cognitive chat request failed:", error);
      setMessages(prev => [
        ...prev,
        {
          role: "assistant",
          content: "COGNITIVE CORE ERROR — Backend chat service unavailable."
        }
      ]);
    } finally {
      setLoading(false);
    }
  }, [input, loading]);


  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [messages]);

  return (
    <div style={{
      display: "flex", flexDirection: "column", height: "100%",
      backdropFilter: "blur(20px)", background: T.surface,
      borderRadius: "6px", border: `1px solid ${T.border}`, overflow: "hidden",
    }}>
      <div style={{ padding: "18px 20px", borderBottom: `1px solid ${T.border}`, background: "rgba(0,0,0,0.3)" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, color: T.accent, fontFamily: "'Share Tech Mono', monospace", letterSpacing: "0.12em" }}>
          ◈ COGNITIVE CORE INTERFACE
        </div>
        <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", marginTop: "3px" }}>
          STATUS: CONNECTED TO SYSTEM INTELLIGENCE
        </div>
      </div>

      <div ref={chatRef} style={{ flex: 1, overflowY: "auto", padding: "16px", display: "flex", flexDirection: "column", gap: "10px" }}>
        {messages.map((msg, i) => (
          <div key={i} style={{
            alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
            maxWidth: "88%",
            padding: "10px 14px",
            borderRadius: "4px",
            background: msg.role === "user"
              ? `linear-gradient(135deg, ${T.primary}cc, ${T.accent}bb)`
              : "rgba(0,212,255,0.05)",
            border: msg.role === "assistant" ? `1px solid ${T.border}` : "none",
            fontSize: "12px", lineHeight: "1.65", color: T.text,
            animation: "slideIn 0.3s ease-out",
            fontFamily: "'Share Tech Mono', monospace",
          }}>
            {msg.role === "assistant" && <span style={{ color: T.accent, marginRight: "6px" }}>◈</span>}
            {msg.content}
          </div>
        ))}
        {loading && (
          <div style={{
            alignSelf: "flex-start", padding: "10px 14px", borderRadius: "4px",
            background: "rgba(0,212,255,0.05)", border: `1px solid ${T.border}`,
            fontSize: "12px", color: T.accent, fontFamily: "'Share Tech Mono', monospace",
            animation: "pulse 1s infinite",
          }}>
            ◈ PROCESSING...
          </div>
        )}
      </div>

      {/* Quick actions */}
      <div style={{ padding: "8px 16px", borderTop: `1px solid ${T.border}`, display: "flex", gap: "6px", flexWrap: "wrap" }}>
        {["status", "why memory", "explain alerts", "what changed", "recommend"].map(cmd => (
          <button
            key={cmd}
            onClick={() => { setInput(cmd); }}
            style={{
              background: "rgba(0,212,255,0.06)", border: `1px solid ${T.border}`,
              borderRadius: "3px", padding: "3px 8px", fontSize: "9px",
              color: T.textMuted, cursor: "pointer", fontFamily: "'Share Tech Mono', monospace",
              letterSpacing: "0.06em", transition: "all 0.15s",
            }}
            onMouseEnter={e => { e.currentTarget.style.background = "rgba(0,212,255,0.14)"; e.currentTarget.style.color = T.accent; }}
            onMouseLeave={e => { e.currentTarget.style.background = "rgba(0,212,255,0.06)"; e.currentTarget.style.color = T.textMuted; }}
          >
            {cmd}
          </button>
        ))}
      </div>

      <div style={{ padding: "12px 16px", borderTop: `1px solid ${T.border}`, background: "rgba(0,0,0,0.25)" }}>
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === "Enter" && sendMessage()}
            placeholder="> QUERY SYSTEM..."
            style={{
              flex: 1, background: "rgba(0,212,255,0.04)",
              border: `1px solid ${T.border}`, borderRadius: "4px",
              padding: "9px 12px", color: T.text, fontSize: "12px", outline: "none",
              fontFamily: "'Share Tech Mono', monospace",
              letterSpacing: "0.04em",
            }}
          />
          <button
            onClick={sendMessage}
            disabled={loading || !input.trim()}
            style={{
              background: `linear-gradient(135deg, ${T.primary}, ${T.accent})`,
              border: "none", borderRadius: "4px", padding: "0 18px",
              color: "#050916", fontSize: "12px", fontWeight: 700,
              cursor: loading ? "not-allowed" : "pointer",
              opacity: loading || !input.trim() ? 0.4 : 1,
              fontFamily: "'Rajdhani', sans-serif", letterSpacing: "0.08em",
              transition: "all 0.2s",
            }}
          >
            SEND
          </button>
        </div>
      </div>
    </div>
  );
};

/* ── EVENT LOG ────────────────────────────────────────────── */
interface SystemEvent {
  id?: string;
  rule_id?: string;
  type?: string;
  event?: string;
  message?: string;
  severity?: string;
  timestamp?: string | number;
  time?: string | number;
  fired_at?: number;
  resolved_at?: number | null;
  acknowledged_at?: number | null;
  snoozed_until?: number | null;
  metrics?: Record<string, unknown>;
  sent_to?: string[];
  [key: string]: unknown;
}

interface AlertSuppression {
  process_name: string;
  suppressed_until: number;
}

interface EventLogProps {
  events?: SystemEvent[];
  selectedId?: string;
  onSelect?: (event: SystemEvent) => void;
}

const EventLog = ({ events, selectedId, onSelect }: EventLogProps) => {
  const items = events ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
      {items.slice(0, 7).map((e, i) => {
        const color = e.severity === "CRITICAL" ? T.danger : e.severity === "HIGH" ? T.warning : e.severity === "MEDIUM" ? T.accent : T.textDim;
        const content = (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "3px" }}>
              <span style={{ fontWeight: 700, color, fontSize: "10px" }}>{e.severity}</span>
              <span style={{ fontSize: "9px", color: T.textDim }}>{e.timestamp || "NOW"}</span>
            </div>
            <div style={{ color: T.textMuted, fontSize: "10px" }}>{e.message}</div>
          </>
        );
        const style = {
            padding: "9px 12px", borderRadius: "4px",
            background: "rgba(0,0,0,0.25)",
            borderLeft: `2px solid ${color}`,
            fontSize: "11px", color: T.text,
            fontFamily: "'Share Tech Mono', monospace",
            animation: `slideIn ${0.3 + i * 0.08}s ease-out`,
            outline: selectedId && selectedId === e.id ? `1px solid ${T.accent}` : "none",
          };
        return onSelect ? (
          <button key={i} type="button" onClick={() => onSelect(e)} style={{ ...style, width: "100%", textAlign: "left", cursor: "pointer", borderTop: "none", borderRight: "none", borderBottom: "none" }}>
            {content}
          </button>
        ) : (
          <div key={i} style={style}>{content}</div>
        );
      })}
    </div>
  );
};

function alertRecommendation(event: SystemEvent): string {
  if (event.rule_id?.includes("mem_forecast")) {
    return "Review the suspected process and close or restart it only after confirming it is safe to do so.";
  }
  if (event.rule_id?.includes("mem")) {
    return "Check the largest memory consumers and close unnecessary applications.";
  }
  if (event.rule_id?.includes("cpu")) {
    return "Check sustained CPU consumers and verify whether a workload or process is expected.";
  }
  if (event.rule_id?.includes("disk")) {
    return "Review disk usage and remove or archive files only after checking retention requirements.";
  }
  return "Review the evidence and confirm whether this condition is expected before taking action.";
}

interface AlertDetailsProps {
  event: SystemEvent;
  acknowledged: boolean;
  snoozedUntil?: number;
  suppressedProcess?: string;
  onAcknowledge: () => void | Promise<void>;
  onSnooze: () => void | Promise<void>;
  onUnsnooze: () => void | Promise<void>;
  onSuppressProcess: () => void | Promise<void>;
  onUnsuppressProcess: () => void | Promise<void>;
  controlError?: string | null;
}

const AlertDetails = ({
  event,
  acknowledged,
  snoozedUntil,
  suppressedProcess,
  onAcknowledge,
  onSnooze,
  onUnsnooze,
  onSuppressProcess,
  onUnsuppressProcess,
  controlError,
}: AlertDetailsProps) => {
  const metrics = event.metrics ?? {};
  const process = metrics.memory_forecast_process;
  const currentMemory = metrics.memory;
  const forecastStatus = metrics.memory_forecast_status;
  const minutesToCritical = metrics.memory_forecast_minutes_to_90;
  const firedAt = event.fired_at
    ? new Date(event.fired_at * 1000).toLocaleString()
    : event.timestamp || "Unknown";

  return (
    <div style={{ marginTop: 10, padding: "12px", borderRadius: 4, background: "rgba(0,212,255,0.05)", border: `1px solid ${T.accent}45`, fontFamily: "'Share Tech Mono', monospace" }}>
      <div style={{ color: T.accent, fontSize: 9, letterSpacing: "0.12em", marginBottom: 8 }}>ALERT DETAILS</div>
      <div style={{ color: T.text, fontSize: 11, marginBottom: 8 }}>{event.message || "System alert"}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, color: T.textMuted, fontSize: 9 }}>
        <div>Severity: {event.severity || "UNKNOWN"}</div>
        <div>Started: {firedAt}</div>
        <div>Status: {event.resolved_at ? "Resolved" : "Active"}</div>
        {typeof currentMemory === "number" && <div>Host memory: {currentMemory.toFixed(1)}%</div>}
        {typeof forecastStatus === "string" && <div>Forecast: {forecastStatus}</div>}
        {typeof process === "string" && <div>Suspected process: {process}</div>}
      </div>
      {typeof minutesToCritical === "number" && (
        <div style={{ color: T.warning, fontSize: 9, marginTop: 8 }}>
          Estimated time to 90% memory: {minutesToCritical.toFixed(1)} minutes
        </div>
      )}
      <div style={{ marginTop: 9, paddingTop: 8, borderTop: `1px solid ${T.border}` }}>
        <div style={{ color: T.accent, fontSize: 9, marginBottom: 4 }}>NOTIFICATION AUDIT</div>
        {event.snoozed_until ? (
          <div style={{ color: T.warning, fontSize: 9 }}>
            Notifications snoozed until {new Date(event.snoozed_until * 1000).toLocaleTimeString()}.
          </div>
        ) : event.sent_to && event.sent_to.length > 0 ? (
          <div style={{ color: T.success, fontSize: 9 }}>
            Confirmed delivery: {event.sent_to.join(", ")}
          </div>
        ) : (
          <div style={{ color: T.textDim, fontSize: 9 }}>
            No successful notification channel recorded.
          </div>
        )}
        <div style={{ color: T.textDim, fontSize: 8, marginTop: 4 }}>
          This records confirmed channels only; unavailable channels are not inferred.
        </div>
      </div>
      <div style={{ color: T.textDim, fontSize: 9, lineHeight: 1.5, marginTop: 8 }}>
        Recommended next step: {alertRecommendation(event)}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
        <button type="button" onClick={() => void onAcknowledge()} disabled={acknowledged} style={{ border: `1px solid ${T.border}`, borderRadius: 3, background: acknowledged ? "rgba(0,255,157,0.08)" : "transparent", color: acknowledged ? T.success : T.textMuted, cursor: acknowledged ? "default" : "pointer", padding: "5px 8px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
          {acknowledged ? "ACKNOWLEDGED" : "ACKNOWLEDGE"}
        </button>
        <button type="button" onClick={() => void (snoozedUntil ? onUnsnooze() : onSnooze())} style={{ border: `1px solid ${T.border}`, borderRadius: 3, background: snoozedUntil ? "rgba(255,170,0,0.08)" : "transparent", color: T.textMuted, cursor: "pointer", padding: "5px 8px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
          {snoozedUntil ? "UNSNOOZE" : "SNOOZE 30M"}
        </button>
        {typeof process === "string" && (
          <button type="button" onClick={() => void (suppressedProcess === process ? onUnsuppressProcess() : onSuppressProcess())} style={{ border: `1px solid ${T.border}`, borderRadius: 3, background: suppressedProcess === process ? "rgba(255,176,32,0.08)" : "transparent", color: suppressedProcess === process ? T.warning : T.textMuted, cursor: "pointer", padding: "5px 8px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
            {suppressedProcess === process ? `UNSUPPRESS ${process}` : `SUPPRESS ${process}`}
          </button>
        )}
      </div>
      {controlError && <div style={{ color: T.danger, fontSize: 9, marginTop: 7 }}>{controlError}</div>}
      <div style={{ color: T.textDim, fontSize: 8, marginTop: 7 }}>
        Controls persist for this account. They do not stop or terminate the process.
      </div>
    </div>
  );
};

/* ── DATA STREAM BAR ──────────────────────────────────────── */
interface DataBarProps {
  value: number;
  color: string;
  label: string;
  max?: number;
}

const DataBar = ({ value, color, label, max = 100 }: DataBarProps) => {
  const pct = Math.min(100, (value / max) * 100);
  const isHigh = pct > 75;
  const barColor = isHigh ? T.danger : pct > 50 ? T.warning : color;
  return (
    <div style={{ marginBottom: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", fontFamily: "'Share Tech Mono', monospace", marginBottom: "5px" }}>
        <span style={{ color: T.textMuted }}>{label}</span>
        <span style={{ color: barColor, fontWeight: 700 }}>{value.toFixed(1)}%</span>
      </div>
      <div style={{ height: "7px", borderRadius: "2px", background: "rgba(0,0,0,0.5)", overflow: "hidden", position: "relative" }}>
        <div style={{
          width: `${pct}%`, height: "100%",
          background: `linear-gradient(90deg, ${color}99, ${barColor})`,
          boxShadow: `0 0 12px ${barColor}70`,
          transition: "width 0.8s cubic-bezier(0.4,0,0.2,1)",
          borderRadius: "2px",
        }} />
        {/* tick marks at 25/50/75% */}
        {[25, 50, 75].map(tick => (
          <div key={tick} style={{
            position: "absolute", top: 0, left: `${tick}%`,
            width: "1px", height: "100%",
            background: "rgba(255,255,255,0.06)",
          }} />
        ))}
      </div>
    </div>
  );
};

/* ── HEALTH CHECK HISTORY ─────────────────────────────────── */
interface UptimeDotsProps {
  history: HistoryPoint[];
}

const UptimeDots = ({ history }: UptimeDotsProps) => {
  const points = history.slice(-30);

  return (
    <div style={{ display: "flex", gap: "3px", flexWrap: "wrap" }}>
      {points.map((point, i) => {
        const health = point.health ?? 0;
        const ok = health > 70;

        return (
          <div key={i} style={{
            width: "7px", height: "18px", borderRadius: "1px",
            background: ok ? T.success : T.danger,
            opacity: 0.4 + ((i + 1) / Math.max(points.length, 1)) * 0.6,
            boxShadow: ok ? `0 0 4px ${T.success}40` : `0 0 4px ${T.danger}60`,
          }} />
        );
      })}
    </div>
  );
};

/* ── BACKEND TELEMETRY TYPES ─────────────────────────────── */
interface PipelineData {
  decision?: {
    action?: string;
    risk_level?: string;
    confidence?: number;
    auto_execute?: boolean;
    requires_confirmation?: boolean;
    executable?: boolean;
    timestamp?: string;
    root_cause?: {
      type?: string;
      process?: string | null;
      confidence?: number;
      severity?: number;
      evidence?: string[];
      recommended_action?: string;
    } | null;
  };
  system_risk?: number;
  root_cause?: unknown;
  causal?: {
    primary_cause?: unknown;
  };
  prediction?: {
    type?: string;
    confidence?: number;
  };
}

interface ForecastData {
  summary?: string;
  direction?: string;
  peak_risk?: string;
  first_risk_at?: number | null;
  confidence?: number;
  confidence_label?: string;
  trustworthy?: boolean;
  trend_insights?: Array<{
    metric?: string;
    direction?: string;
    rate?: string;
    concern?: boolean;
    detail?: string;
  }>;
  what_to_watch?: string[];
  data_age_minutes?: number;
  points?: Array<{
    t?: number;
    cpu?: number;
    memory?: number;
    anomaly?: number;
    risk?: string;
    label?: string;
    explanation?: string;
  }>;
}

interface SystemStatus {
  cpu_percent?: number;
  memory?: number;
  disk_percent?: number;
  network_percent?: number;
  network_sent_bytes_per_sec?: number;
  network_recv_bytes_per_sec?: number;
  anomaly_score?: number;
  health_score?: number;
  severity?: string;
  reason?: string;
  latest_decision?: {
    action?: string;
    confidence?: number;
    priority?: string;
  };
  intelligence?: {
    anomaly_score?: number;
    stability?: number;
    features?: {
      disk?: number;
      network?: number;
    };
    fusion?: {
      cause?: unknown;
    };
  };
  patterns?: Array<{
    type?: string;
    severity?: string;
    frequency?: string;
    [key: string]: unknown;
  }>;
  events?: SystemEvent[];
  stability?: number;
  collection?: {
    state?: string;
    sample_age_seconds?: number | null;
    samples_in_memory?: number;
    gap_count?: number;
    synthetic_metrics?: boolean;
    last_error?: string | null;
  };
  model_quality?: {
    model_version?: string;
    model_source?: string;
    devices?: number;
    elevated_drift_devices?: number;
    status?: string;
    rollback_available?: boolean;
    rollback_policy?: string;
  };
  data_quality?: {
    status?: string;
    source?: string;
    fresh?: boolean;
  };
  memory_pressure_forecast?: {
    status?: "warming_up" | "normal" | "elevated" | "critical";
    current_percent?: number | null;
    rate_percent_per_minute?: number | null;
    minutes_to_90_percent?: number | null;
    likely_process?: ProcessTrendEntry | null;
    explanation?: string;
  };
  system_identity?: {
    platform?: string;
    platform_release?: string;
    architecture?: string;
    logical_cpu_count?: number;
  };
  [key: string]: unknown;
}

interface ProcessTrendEntry {
  pid?: number;
  name?: string;
  cpu_percent?: number;
  memory_percent?: number;
}

interface ProcessTrendSample {
  timestamp: number;
  top_cpu?: ProcessTrendEntry[];
  top_memory?: ProcessTrendEntry[];
}

interface SnapshotRollup {
  device_id?: string | null;
  bucket_ts: number;
  samples: number;
  cpu_avg: number;
  mem_avg: number;
  disk_avg: number;
  net_avg: number;
  anomaly_avg: number;
  health_avg: number;
}

interface CognitivePattern {
  type?: string;
  seen?: number;
  prevented?: number;
  accuracy?: number;
  lead_time?: number;
  confidence?: number;
  data_quality?: string;
  trustworthy?: boolean;
}

interface DnaData {
  patterns?: number;
  pattern_list?: CognitivePattern[];
  total_failures?: number;
  prevented?: number;
}

interface BackendAction {
  id: string;
  label: string;
  description: string;
  safe?: boolean;
  targets?: string[];
}

function formatRootCause(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;

  const cause = value as Record<string, unknown>;
  for (const field of [cause.type, cause.process]) {
    if (typeof field === "string" && field.length > 0) return field;
  }

  return "Root cause detected";
}

function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0 B/s";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  let value = bytesPerSecond;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

interface BackendActionResult {
  success?: boolean;
  action_id?: string;
  process_count?: number;
  details?: string[];
  risk?: string;
  remediation_candidate?: boolean;
  primary_process?: {
    pid?: number;
    name?: string;
    cpu_percent?: number;
    memory_percent?: number;
    risk_level?: string;
    confidence?: number;
    classification?: string;
  } | null;
  processes?: Array<{
    pid?: number;
    name?: string;
    cpu_percent?: number;
    memory_percent?: number;
    risk_level?: string;
    confidence?: number;
    classification?: string;
  }>;
  policy?: {
    automatic_termination?: boolean;
    protected_pid_1?: boolean;
    protected_backend_pid?: boolean;
    identity_required?: boolean;
    creation_time_required?: boolean;
    review_required_for_uncertain_processes?: boolean;
  };
  note?: string;
  error?: string;
  blocked?: boolean;
  reason?: string;
}


interface HistoryPoint {
  time: number;
  label: string;
  cpu: number;
  memory: number;
  disk: number;
  network: number;
  anomaly: number;
  health: number;
  stability: number;
}

/* ── MAIN DASHBOARD ──────────────────────────────────────── */
interface DashboardProps {
  onLogout?: () => void | Promise<void>;
  onViewDemo?: () => void | Promise<void>;
}

export default function Dashboard({ onLogout, onViewDemo }: DashboardProps) {

  const [showLogAnalyzer, setShowLogAnalyzer] = useState(false);
  const [showDesktopSettings, setShowDesktopSettings] = useState(false);
  const [showSetupWizard, setShowSetupWizard] = useState(() => {
    try {
      return window.localStorage.getItem("cvis:setup-complete") !== "true";
    } catch {
      return true;
    }
  });
  const [showMemoryDetails, setShowMemoryDetails] = useState(false);
  const [desktopSettingsAvailable, setDesktopSettingsAvailable] = useState(false);
  const [quitPending, setQuitPending] = useState(false);
  const [quitError, setQuitError] = useState("");
  const [cognitivePredictions, setCognitivePredictions] = useState<CognitivePrediction[]>([]);
  const [predictionAccuracy, setPredictionAccuracy] = useState<PredictionAccuracy | null>(null);
  const [cognitiveIncidents, setCognitiveIncidents] = useState<CognitiveIncident[]>([]);
  const [incidentReplay, setIncidentReplay] = useState<CognitiveIncidentReplay | null>(null);
  const [incidentReplayBusy, setIncidentReplayBusy] = useState<string | null>(null);
  const [incidentWorkflowBusy, setIncidentWorkflowBusy] = useState<string | null>(null);
  const [incidentNoteDrafts, setIncidentNoteDrafts] = useState<Record<string, string>>({});
  const [incidentAssigneeDrafts, setIncidentAssigneeDrafts] = useState<Record<string, string>>({});
  const notificationSeen = useRef<Set<string>>(new Set());
  const notificationInitialized = useRef(false);
  const [predictionBusy, setPredictionBusy] = useState<string | null>(null);

  const [data, setData] = useState<SystemStatus>({});
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [forecast, setForecast] = useState<ForecastData>({});
  const [alertEvents, setAlertEvents] = useState<SystemEvent[]>([]);
  const [alertSuppressions, setAlertSuppressions] = useState<AlertSuppression[]>([]);
  const [selectedAlert, setSelectedAlert] = useState<SystemEvent | null>(null);
  const [alertSeverityFilter, setAlertSeverityFilter] = useState("ALL");
  const [alertStatusFilter, setAlertStatusFilter] = useState("ACTIVE");
  const [alertProcessFilter, setAlertProcessFilter] = useState("");
  const [alertTimeFilter, setAlertTimeFilter] = useState("24h");
  const [acknowledgedAlerts, setAcknowledgedAlerts] = useState<Record<string, boolean>>({});
  const [snoozedAlerts, setSnoozedAlerts] = useState<Record<string, number>>({});
  const [suppressedProcesses, setSuppressedProcesses] = useState<Record<string, boolean>>({});
  const [alertControlError, setAlertControlError] = useState<string | null>(null);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [dna, setDna] = useState<DnaData>({});
  const [pipeline, setPipeline] = useState<PipelineData>({});
  const [availableActions, setAvailableActions] = useState<BackendAction[]>([]);
  const [actionsLoaded, setActionsLoaded] = useState(false);
  const [snapshotRollups, setSnapshotRollups] = useState<SnapshotRollup[]>([]);
  const [processTrends, setProcessTrends] = useState<ProcessTrendSample[]>([]);
  const [manualAction, setManualAction] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<BackendActionResult | null>(null);
  const [dashboardQuery, setDashboardQuery] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("cvis:sidebar-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const prevLevel = useRef("OPTIMAL");

  const openIncidentReplay = useCallback(async (incidentId: string) => {
    setIncidentReplayBusy(incidentId);
    try {
      setIncidentReplay(await fetchCognitiveIncidentReplay(incidentId));
    } catch (error) {
      console.error("Incident replay fetch failed:", error);
    } finally {
      setIncidentReplayBusy(null);
    }
  }, []);

  const updateIncidentWorkflow = useCallback(async (
    incidentId: string,
    payload: { status?: "open" | "investigating" | "resolved"; assignee?: string; note?: string },
  ) => {
    setIncidentWorkflowBusy(incidentId);
    try {
      const updated = await updateCognitiveIncidentWorkflow(incidentId, payload);
      setCognitiveIncidents((current) => current.map((incident) => (
        incident.incident_id === incidentId ? { ...incident, ...updated } : incident
      )));
      if (payload.note) {
        setIncidentNoteDrafts((current) => ({ ...current, [incidentId]: "" }));
      }
    } catch (error) {
      console.error("Incident workflow update failed:", error);
    } finally {
      setIncidentWorkflowBusy(null);
    }
  }, []);

  useEffect(() => {
    try {
      setAcknowledgedAlerts(JSON.parse(window.localStorage.getItem("cvis:acknowledged-alerts") || "{}"));
      setSnoozedAlerts(JSON.parse(window.localStorage.getItem("cvis:snoozed-alerts") || "{}"));
      setSuppressedProcesses(JSON.parse(window.localStorage.getItem("cvis:suppressed-processes") || "{}"));
    } catch (error) {
      console.error("Could not restore alert controls:", error);
    }
  }, []);

  useEffect(() => {
    const ids = alertEvents
      .map((event) => event.id)
      .filter((id): id is string => Boolean(id));
    if (!notificationInitialized.current) {
      ids.forEach((id) => notificationSeen.current.add(id));
      notificationInitialized.current = true;
      return;
    }
    if (window.localStorage.getItem("cvis:browser-notifications") !== "true" || !("Notification" in window) || Notification.permission !== "granted") {
      ids.forEach((id) => notificationSeen.current.add(id));
      return;
    }
    alertEvents.forEach((event) => {
      if (!event.id || notificationSeen.current.has(event.id)) return;
      notificationSeen.current.add(event.id);
      if (["CRITICAL", "HIGH"].includes(String(event.severity).toUpperCase())) {
        new Notification(`CVIS ${event.severity ?? "HIGH"} alert`, {
          body: event.message ?? "A new high-severity system event requires attention.",
        });
      }
    });
  }, [alertEvents]);

  useEffect(() => {
    try {
      window.localStorage.setItem("cvis:sidebar-collapsed", String(sidebarCollapsed));
    } catch (error) {
      console.error("Could not persist sidebar preference:", error);
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [sidebarOpen]);

  const navigateSidebar = useCallback((target: "overview" | "devices" | "telemetry" | "incidents" | "decisions" | "replay" | "actions" | "setup" | "settings") => {
    if (target === "settings") {
      setShowDesktopSettings(true);
    } else if (target === "setup") {
      setShowSetupWizard(true);
    } else {
      document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setSidebarOpen(false);
  }, []);

  const acknowledgeAlert = useCallback(async (alertId: string) => {
    setAlertControlError(null);
    try {
      await acknowledgeHostedAlert(alertId);
    } catch (error) {
      console.error("Could not persist alert acknowledgement:", error);
      setAlertControlError("Could not save acknowledgement. Check operator access and try again.");
      return;
    }
    setAcknowledgedAlerts((current) => {
      const next = { ...current, [alertId]: true };
      window.localStorage.setItem("cvis:acknowledged-alerts", JSON.stringify(next));
      return next;
    });
  }, []);

  const snoozeAlert = useCallback(async (alertId: string) => {
    setAlertControlError(null);
    try {
      await snoozeHostedAlert(alertId, 30);
    } catch (error) {
      console.error("Could not persist alert snooze:", error);
      setAlertControlError("Could not save snooze. Check operator access and try again.");
      return;
    }
    setSnoozedAlerts((current) => {
      const next = { ...current, [alertId]: Date.now() + 30 * 60 * 1000 };
      window.localStorage.setItem("cvis:snoozed-alerts", JSON.stringify(next));
      return next;
    });
  }, []);

  const unsnoozeAlert = useCallback(async (alertId: string) => {
    setAlertControlError(null);
    try {
      await unsnoozeHostedAlert(alertId);
    } catch (error) {
      console.error("Could not remove alert snooze:", error);
      setAlertControlError("Could not remove snooze. Check operator access and try again.");
      return;
    }
    setSnoozedAlerts((current) => {
      const next = { ...current };
      delete next[alertId];
      window.localStorage.setItem("cvis:snoozed-alerts", JSON.stringify(next));
      return next;
    });
  }, []);

  const suppressProcess = useCallback(async (processName: string) => {
    setAlertControlError(null);
    try {
      await suppressAlertProcess(processName, 60);
    } catch (error) {
      console.error("Could not persist process suppression:", error);
      setAlertControlError("Could not save process suppression. Check operator access and try again.");
      return;
    }
    setSuppressedProcesses((current) => {
      const next = { ...current, [processName]: true };
      window.localStorage.setItem("cvis:suppressed-processes", JSON.stringify(next));
      return next;
    });
  }, []);

  const unsuppressProcess = useCallback(async (processName: string) => {
    setAlertControlError(null);
    try {
      await unsuppressAlertProcess(processName);
    } catch (error) {
      console.error("Could not remove process suppression:", error);
      setAlertControlError("Could not remove process suppression. Check operator access and try again.");
      return;
    }
    setSuppressedProcesses((current) => {
      const next = { ...current };
      delete next[processName];
      window.localStorage.setItem("cvis:suppressed-processes", JSON.stringify(next));
      return next;
    });
    setAlertSuppressions((current) =>
      current.filter((suppression) => suppression.process_name !== processName)
    );
  }, []);

  const quitCvis = useCallback(async () => {
    if (!window.confirm("Quit CVIS and stop all monitoring and system-data collection?")) {
      return;
    }
    setQuitPending(true);
    setQuitError("");
    try {
      await quitDesktopApp();
    } catch (error) {
      console.error("[CVIS] Could not quit the desktop app:", error);
      setQuitPending(false);
      setQuitError("Quit failed. Use Quit CVIS from the tray menu.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchDesktopSettings()
      .then((settings) => {
        if (active) setDesktopSettingsAvailable(settings.available);
      })
      .catch(() => {
        if (active) setDesktopSettingsAvailable(false);
      });
    return () => { active = false; };
  }, []);

  const fetchAvailableActions = useCallback(async () => {
    try {
      const response = await api.get<BackendAction[]>("/actions/available");
      setAvailableActions(Array.isArray(response.data) ? response.data : []);
      setActionError(null);
    } catch (error) {
      console.error("[AIOps] Failed to load available actions:", error);
      setActionError("ACTION REGISTRY UNAVAILABLE");
    } finally {
      setActionsLoaded(true);
    }
  }, []);

  const executeManualAction = useCallback(async (action: BackendAction) => {
    if (actionLoading) return;

    setActionLoading(action.id);
    setManualAction(null);
    setActionError(null);
    setActionResult(null);

    try {
      const response = await api.post(
        "/actions/execute",
        null,
        { params: { action_id: action.id } }
      );

      const result = response.data;

      if (result.success) {
        setActionResult(result);
        setManualAction(`${action.label} — COMPLETED`);
      } else if (result.blocked) {
        setActionError(
          `${action.label} — BLOCKED: ${result.reason ?? "backend safety policy"}`
        );
      } else {
        setActionError(
          `${action.label} — FAILED: ${
            result.error ?? result.details?.[0] ?? "unknown error"
          }`
        );
      }
    } catch (error) {
      console.error("[AIOps] Action execution failed:", error);
      setActionError(`${action.label} — REQUEST FAILED`);
    } finally {
      setActionLoading(null);
    }
  }, [actionLoading]);

  useEffect(() => {
    fetchAvailableActions();
  }, [fetchAvailableActions]);

  useEffect(() => {
    let cancelled = false;
    let telemetryInFlight = false;

    const fetchTelemetry = async () => {
      if (telemetryInFlight) return;

      telemetryInFlight = true;

      try {
        const response = await api.get<SystemStatus>("/os/status");
        const json = response.data;

        if (cancelled) return;

        console.log("[AIOps] Backend response:", json);
        setData(json);

        const newPoint: HistoryPoint = {
          time: Date.now(),
          label: new Date().toLocaleTimeString("en-US", {
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
          cpu: json.cpu_percent ?? 0,
          memory: json.memory ?? 0,
          disk: json.disk_percent
            ?? ((json.intelligence?.features?.disk ?? 0) * 100),
          network: json.network_percent
            ?? ((json.intelligence?.features?.network ?? 0) * 100),
          anomaly: Math.min(
            100,
            (json.anomaly_score ?? json.intelligence?.anomaly_score ?? 0) * 100
          ),
          health: json.health_score ?? 0,
          stability: json.stability ?? 0,
        };

        setHistory(prev => [...prev.slice(-39), newPoint]);
      } catch (error) {
        if (cancelled) return;

        console.error("[AIOps] Backend telemetry unavailable:", error);

        // IMPORTANT: no synthetic telemetry fallback.
        // Keep the last verified backend values on screen.
      } finally {
        telemetryInFlight = false;
      }
    };

    const fetchPipeline = async () => {
      try {
        const pipelineResponse = await api.get<PipelineData>("/cognitive/pipeline");

        if (cancelled) return;

        setPipeline(pipelineResponse.data);
      } catch (error) {
        if (cancelled) return;

        console.error("Cognitive pipeline fetch failed:", error);
      }
    };

    const fetchForecast = async () => {
      try {
        const forecastResponse = await api.get<ForecastData>("/cognitive/forecast");

        if (cancelled) return;

        setForecast(forecastResponse.data);
      } catch (error) {
        if (cancelled) return;

        console.error("Forecast fetch failed:", error);
      }
    };

    const fetchAlertHistory = async () => {
      try {
        const alertsResponse = await api.get<SystemEvent[]>("/alerts/history?limit=10");
        let suppressions: AlertSuppression[] = [];
        try {
          suppressions = await fetchAlertProcessSuppressions();
        } catch (error) {
          console.error("Alert suppression fetch failed:", error);
        }

        if (cancelled) return;

        const alerts = (alertsResponse.data ?? []).map((alert) => ({
            ...alert,
            message:
              alert.message ??
              alert.event ??
              alert.type ??
              "Alert recorded",
            timestamp: alert.timestamp ?? alert.time ?? "NOW",
            severity: alert.severity ?? "INFO",
          }));
        setAlertEvents(alerts);
        setAlertSuppressions(suppressions);
        setAcknowledgedAlerts((current) => ({
          ...Object.fromEntries(
            alerts
              .filter((alert) => alert.id && alert.acknowledged_at)
              .map((alert) => [alert.id as string, true])
          ),
          ...current,
        }));
        setSnoozedAlerts((current) => ({
          ...Object.fromEntries(
            alerts
              .filter((alert) => alert.id && alert.snoozed_until)
              .map((alert) => [alert.id as string, alert.snoozed_until as number])
          ),
          ...current,
        }));
        setSelectedAlert((current) => (
          current?.id
            ? alerts.find((event) => event.id === current.id) ?? current
            : current
        ));
        setEventsLoaded(true);
      } catch (error) {
        if (cancelled) return;

        console.error("Alert history fetch failed:", error);
        setEventsLoaded(true);
      }
    };

    const fetchDna = async () => {
      try {
        const dnaResponse = await api.get<DnaData>("/cognitive/dna");

        if (cancelled) return;

        setDna(dnaResponse.data);
      } catch (error) {
        if (cancelled) return;

        console.error("Cognitive DNA fetch failed:", error);
      }
    };

    const fetchSnapshotRollups = async () => {
      try {
        const response = await api.get<SnapshotRollup[]>(
          "/db/snapshots/rollups?hours=168"
        );
        if (cancelled) return;
        setSnapshotRollups(Array.isArray(response.data) ? response.data : []);
      } catch (error) {
        if (cancelled) return;
        console.error("Telemetry rollup fetch failed:", error);
      }
    };

    const fetchPredictionAccuracySummary = async () => {
      try {
        const result = await fetchPredictionAccuracy();
        if (cancelled) return;
        setPredictionAccuracy(result);
      } catch (error) {
        if (cancelled) return;
        console.error("Prediction accuracy fetch failed:", error);
      }
    };

    const fetchProcessTrends = async () => {
      try {
        const response = await api.get<ProcessTrendSample[]>(
          "/os/process-trends?limit=60"
        );
        if (cancelled) return;
        setProcessTrends(Array.isArray(response.data) ? response.data : []);
      } catch (error) {
        if (cancelled) return;
        console.error("Process trend fetch failed:", error);
      }
    };

    const fetchIncidents = async () => {
      try {
        const result = await fetchCognitiveIncidents();
        if (cancelled) return;
        setCognitiveIncidents(Array.isArray(result) ? result : []);
      } catch (error) {
        if (cancelled) return;
        console.error("Incident timeline fetch failed:", error);
      }
    };

    // Initial load.
    fetchTelemetry();
    fetchPipeline();
    fetchForecast();
    fetchAlertHistory();
    fetchDna();
    fetchSnapshotRollups();
    fetchPredictionAccuracySummary();
    fetchIncidents();
    fetchProcessTrends();

    // Telemetry is lightweight and remains responsive.
    const telemetryId = setInterval(fetchTelemetry, 500);

    // Cognitive pipeline performs DQN simulation/training, so poll less often.
    const pipelineId = setInterval(fetchPipeline, 2000);

    // Forecast has its own backend cache and changes much more slowly.
    const forecastId = setInterval(fetchForecast, 10000);
    const alertId = setInterval(fetchAlertHistory, 5000);
    const dnaId = setInterval(fetchDna, 30000);
    const rollupId = setInterval(fetchSnapshotRollups, 60000);
    const accuracyId = setInterval(fetchPredictionAccuracySummary, 60000);
    const incidentsId = setInterval(fetchIncidents, 15000);
    const processTrendsId = setInterval(fetchProcessTrends, 10000);

    return () => {
      cancelled = true;
      clearInterval(telemetryId);
      clearInterval(pipelineId);
      clearInterval(forecastId);
      clearInterval(alertId);
      clearInterval(dnaId);
      clearInterval(rollupId);
      clearInterval(accuracyId);
      clearInterval(incidentsId);
      clearInterval(processTrendsId);
    };
  }, []);

  // ── Derived state ──
  const health = data.health_score ?? history[history.length - 1]?.health ?? 0;
  const anomaly = data.anomaly_score ?? data.intelligence?.anomaly_score ?? 0;
  const stability = data.stability ?? history[history.length - 1]?.stability ?? 0;
  const decision = {
    ...(data.latest_decision ?? {}),
    ...(pipeline.decision ?? {}),
  };
  const decisionRootCause =
    formatRootCause(pipeline.decision?.root_cause) ||
    formatRootCause(pipeline.causal?.primary_cause) ||
    formatRootCause(pipeline.root_cause) ||
    formatRootCause(data.intelligence?.fusion?.cause);

  // ── Forecast-backed risk ──
  // TP-140: live cognitive prediction polling
  useEffect(() => {
    let cancelled = false;

    const loadPredictions = async () => {
      try {
        const data = await fetchCognitivePredictions();
        if (!cancelled) {
          setCognitivePredictions(Array.isArray(data) ? data : []);
        }
      } catch (error) {
        console.error("Cognitive predictions fetch failed:", error);
      }
    };

    loadPredictions();
    const timer = window.setInterval(loadPredictions, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Current system risk comes from the live cognitive pipeline.
  // Forecast peak risk remains a future-risk indicator.
  const risk =
    pipeline.system_risk !== undefined
      ? pipeline.system_risk
      : Math.min(
          1,
          anomaly * 0.7 + ((100 - health) / 100) * 0.3
        );

  const level =
    risk > 0.75 ? "CRITICAL" :
    risk > 0.45 ? "WARNING" :
    "OPTIMAL";

  const color =
    level === "CRITICAL" ? T.danger :
    level === "WARNING" ? T.warning :
    T.success;

  const isCritical = level === "CRITICAL";
  const isWarning = level === "WARNING";
  const collectionState = data.collection?.state ?? "starting";
  const collectionHealthy =
    collectionState === "healthy" || collectionState === "warming_up";
  const collectionColor =
    collectionState === "healthy" ? T.success :
    collectionState === "warming_up" || collectionState === "starting"
      ? T.warning
      : T.danger;
  const collectionLabel =
    collectionState === "healthy" ? "SERVER LIVE" :
    collectionState === "warming_up" ? "WARMING UP" :
    collectionState === "starting" ? "STARTING" :
    collectionState.toUpperCase();

  useEffect(() => {
    if (level === "CRITICAL" && prevLevel.current !== "CRITICAL") {
      try {
        const AudioContextClass =
          window.AudioContext ||
          (window as typeof window & {
            webkitAudioContext?: typeof AudioContext;
          }).webkitAudioContext;

        if (!AudioContextClass) return;

        const ctx = new AudioContextClass();

        [880, 660, 880].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.frequency.value = freq;
          gain.gain.value = 0.07;

          osc.start(ctx.currentTime + i * 0.18);
          osc.stop(ctx.currentTime + i * 0.18 + 0.14);
        });
      } catch (error) {
        console.error("[AIOps] Unable to play alert notification:", error);
      }
    }

    prevLevel.current = level;
  }, [level]);

  const lastHistory: HistoryPoint =
    history[history.length - 1] ?? {
      time: 0,
      label: "--:--:--",
      cpu: 0,
      memory: 0,
      disk: 0,
      network: 0,
      anomaly: 0,
      health: 0,
    };

  const radarData = [
    { subject: "CPU", value: lastHistory.cpu },
    { subject: "Memory", value: lastHistory.memory },
    { subject: "Disk", value: lastHistory.disk },
    { subject: "Network", value: lastHistory.network },
    // ✅ FIXED: anomaly already scaled 0-100
    { subject: "Anomaly", value: lastHistory.anomaly },
    { subject: "Stability", value: stability * 100 },
  ];

  const learnedPatterns = Array.isArray(dna.pattern_list)
    ? dna.pattern_list
    : [];

  // Sparkline history slices
  const anomalySpark = history.slice(-20).map(h => h.anomaly);
  const rollupSamples = snapshotRollups.reduce(
    (total, point) => total + (point.samples || 0),
    0
  );
  const rollupHealth = rollupSamples
    ? snapshotRollups.reduce(
        (total, point) => total + point.health_avg * point.samples,
        0
      ) / rollupSamples
    : null;
  const rollupAnomaly = rollupSamples
    ? snapshotRollups.reduce(
        (total, point) => total + point.anomaly_avg * point.samples,
        0
      ) / rollupSamples
    : null;
  const rollupStart = snapshotRollups[0]?.bucket_ts;
  const rollupEnd = snapshotRollups[snapshotRollups.length - 1]?.bucket_ts;
  const accuracyPercent =
    predictionAccuracy?.accuracy == null
      ? null
      : predictionAccuracy.accuracy * 100;
  const leadTimeMinutes =
    predictionAccuracy?.average_lead_time_seconds == null
      ? null
      : predictionAccuracy.average_lead_time_seconds / 60;
  const latestProcessSample = processTrends[processTrends.length - 1];
  const topCpuProcesses = latestProcessSample?.top_cpu ?? [];
  const topMemoryProcesses = latestProcessSample?.top_memory ?? [];
  const filteredAlerts = useMemo(() => {
    const now = Date.now();
    const timeWindowMs = alertTimeFilter === "ALL"
      ? null
      : Number(alertTimeFilter.replace("h", "")) * 60 * 60 * 1000;

    return alertEvents.filter((event) => {
      const eventProcess = typeof event.metrics?.memory_forecast_process === "string"
        ? event.metrics.memory_forecast_process
        : "";
      const eventTime = typeof event.fired_at === "number"
        ? event.fired_at * 1000
        : typeof event.timestamp === "number"
          ? event.timestamp * 1000
          : Date.parse(String(event.timestamp ?? ""));

      return (
        (alertSeverityFilter === "ALL" || event.severity === alertSeverityFilter) &&
        (alertStatusFilter === "ALL" ||
          (alertStatusFilter === "ACTIVE" ? !event.resolved_at : Boolean(event.resolved_at))) &&
        (!alertProcessFilter || eventProcess.toLowerCase().includes(alertProcessFilter.toLowerCase())) &&
        (timeWindowMs === null || (Number.isFinite(eventTime) && now - eventTime <= timeWindowMs))
      );
    });
  }, [alertEvents, alertProcessFilter, alertSeverityFilter, alertStatusFilter, alertTimeFilter]);

  const normalizedDashboardQuery = dashboardQuery.trim().toLowerCase();
  const visibleIncidents = useMemo(
    () => cognitiveIncidents.filter((incident) => !normalizedDashboardQuery || [
      incident.incident_id,
      incident.type,
      incident.description,
      incident.status,
      incident.assignee,
      incident.device_id,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedDashboardQuery))),
    [cognitiveIncidents, normalizedDashboardQuery],
  );
  const visiblePredictions = useMemo(
    () => cognitivePredictions.filter((prediction) => !normalizedDashboardQuery || [
      prediction.id,
      prediction.type,
      prediction.message,
      prediction.action,
      prediction.severity,
    ].some((value) => String(value ?? "").toLowerCase().includes(normalizedDashboardQuery))),
    [cognitivePredictions, normalizedDashboardQuery],
  );

  const exportDashboardData = useCallback(() => {
    downloadCsv("cvis-dashboard-export.csv", [
      ...filteredAlerts.map((alert) => ({
        record_type: "alert",
        id: alert.id,
        severity: alert.severity,
        message: alert.message,
        timestamp: alert.timestamp,
        status: alert.resolved_at ? "resolved" : "active",
      })),
      ...cognitiveIncidents.map((incident) => ({
        record_type: "incident",
        id: incident.incident_id,
        severity: incident.severity,
        message: incident.description,
        timestamp: incident.occurred_at,
        status: incident.status,
        assignee: incident.assignee,
      })),
    ]);
  }, [cognitiveIncidents, filteredAlerts]);

  return (
    <>
      <style>{STYLES}</style>
      <CircuitBg isCritical={isCritical} isWarning={isWarning} />
      <Suspense fallback={<div role="status" aria-live="polite">Loading panel…</div>}>
        {showLogAnalyzer && <ErrorLogAnalyzer onClose={() => setShowLogAnalyzer(false)} />}
        {showDesktopSettings && <DesktopSettings onClose={() => setShowDesktopSettings(false)} />}
        {showSetupWizard && (
          <SetupWizard
            onClose={() => setShowSetupWizard(false)}
            onComplete={() => setShowSetupWizard(false)}
          />
        )}
      </Suspense>

      {/* CRT scanline sweep */}
      <div style={{
        position: "fixed", left: 0, width: "100%", height: "3px", zIndex: 999, pointerEvents: "none",
        background: "linear-gradient(transparent, rgba(0,212,255,0.04) 50%, transparent)",
        animation: "scanline 6s linear infinite",
      }} />

      <div className="cvis-shell">
        {sidebarOpen && (
          <button
            type="button"
            className="cvis-sidebar-backdrop"
            aria-label="Close navigation"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <aside className={`cvis-sidebar ${sidebarCollapsed ? "is-collapsed" : ""} ${sidebarOpen ? "is-open" : ""}`} style={{
          background: "rgba(5, 9, 22, 0.94)",
          borderRight: `1px solid ${T.border}`,
          padding: "18px 10px",
          color: T.text,
          fontFamily: "'Share Tech Mono', monospace",
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
            <span className="cvis-sidebar-label" style={{ color: T.accent, fontSize: 12, letterSpacing: "0.08em" }}>CVIS</span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="cvis-sidebar-close"
                aria-label="Close navigation"
                onClick={() => setSidebarOpen(false)}
                style={{ ...headerActionStyle, padding: "6px 8px" }}
              >
                ×
              </button>
              <button
                type="button"
                aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
                onClick={() => setSidebarCollapsed((value) => !value)}
                style={{ ...headerActionStyle, padding: "6px 8px" }}
              >
                {sidebarCollapsed ? "»" : "«"}
              </button>
            </div>
          </div>
          <nav aria-label="Primary navigation" style={{ display: "grid", gap: 8 }}>
            {([
              ["overview", "◈", "Overview"],
              ["devices", "▣", "Devices"],
              ["telemetry", "⌁", "Telemetry"],
              ["incidents", "!", "Incidents"],
              ["decisions", "◇", "AI Decisions"],
              ["replay", "↺", "Replay Lab"],
              ["actions", "▶", "Operator Actions"],
              ["setup", "✦", "Setup Wizard"],
              ["settings", "⚙", "Settings"],
            ] as const).map(([target, icon, label]) => (
              <button
                key={target}
                type="button"
                className="cvis-sidebar-item"
                title={sidebarCollapsed ? label : undefined}
                onClick={() => navigateSidebar(target)}
                style={{ ...headerActionStyle, textAlign: "left", whiteSpace: "nowrap", padding: "9px 10px" }}
              >
                <span className="cvis-sidebar-icon" aria-hidden="true">{icon}</span>
                <span className="cvis-sidebar-label">{label}</span>
              </button>
            ))}
            {onViewDemo && (
              <button
                type="button"
                className="cvis-sidebar-item"
                title={sidebarCollapsed ? "View demo" : undefined}
                onClick={() => void onViewDemo()}
                style={{ ...headerActionStyle, textAlign: "left", whiteSpace: "nowrap", padding: "9px 10px" }}
              >
                <span className="cvis-sidebar-icon" aria-hidden="true">◇</span>
                <span className="cvis-sidebar-label">View demo</span>
              </button>
            )}
          </nav>
        </aside>
        <button
          type="button"
          className="cvis-sidebar-toggle"
          aria-label="Open navigation"
          onClick={() => setSidebarOpen(true)}
          style={{ ...headerActionStyle, display: "none", position: "fixed", top: 12, left: 12, zIndex: 11 }}
        >
          Menu
        </button>
        <div className="cvis-main" style={{
          position: "relative", minHeight: "100vh", padding: "28px 32px",
          color: T.text, fontFamily: "'Rajdhani', sans-serif",
          filter: isCritical ? "brightness(1.06)" : "brightness(1)",
          transition: "filter 0.5s ease",
        }}>

        {/* HEADER */}
        <div className="cvis-header" style={{ marginBottom: "14px", animation: "slideIn 0.4s ease-out" }}>
          <div className="cvis-header-title">
            <div style={{
              fontSize: "26px", fontWeight: 700, letterSpacing: "0.06em",
              fontFamily: "'Rajdhani', sans-serif",
              color: T.accent,
              textShadow: `0 0 30px ${T.accentGlow}`,
              marginBottom: "3px",
            }}>
              ◈ COGNITIVE AIOPS ENGINE
            </div>
            <div style={{ fontSize: "11px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", letterSpacing: "0.08em" }}>
              REAL-TIME AUTONOMOUS SYSTEM INTELLIGENCE v2.4.1
            </div>
          </div>
          <div className="cvis-header-actions">
            <label style={{ display: "flex", alignItems: "center", gap: 6, color: T.textMuted, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
              <span className="cvis-sidebar-label">SEARCH</span>
              <input
                aria-label="Search dashboard data"
                value={dashboardQuery}
                onChange={(event) => setDashboardQuery(event.target.value)}
                placeholder="incidents, alerts, devices"
                style={{ width: 180, maxWidth: "32vw", padding: "8px 9px", color: T.text, background: T.bg, border: `1px solid ${T.borderActive}`, borderRadius: 4, fontFamily: "'Share Tech Mono', monospace", fontSize: 10 }}
              />
            </label>
            <button type="button" onClick={exportDashboardData} style={headerActionStyle}>
              Export CSV
            </button>
            <button type="button" onClick={() => setShowLogAnalyzer(true)} style={headerActionStyle}>
              Analyze Error Logs
            </button>
            <button type="button" onClick={() => setShowSetupWizard(true)} style={headerActionStyle}>
              Setup Wizard
            </button>
            {desktopSettingsAvailable && (
              <button type="button" onClick={() => setShowDesktopSettings(true)} style={headerActionStyle}>
                Settings
              </button>
            )}
            {desktopSettingsAvailable && (
              <button
                type="button"
                onClick={() => void quitCvis()}
                disabled={quitPending}
                style={quitActionStyle}
              >
                {quitPending ? "Stopping CVIS…" : "Quit CVIS"}
              </button>
            )}
            {onLogout && (
              <button type="button" onClick={() => void onLogout()} style={headerActionStyle}>
                Log out
              </button>
            )}
            {/* Collection health indicator */}
            <div
              title={
                data.collection?.sample_age_seconds != null
                  ? `Last sample ${data.collection.sample_age_seconds.toFixed(1)}s ago`
                  : "No telemetry sample received yet"
              }
              style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "10px", fontFamily: "'Share Tech Mono', monospace", color: collectionColor }}
            >
              <div style={{ width: "6px", height: "6px", borderRadius: "50%", background: collectionColor, animation: collectionHealthy ? "pulse 1.5s infinite" : undefined, boxShadow: `0 0 6px ${collectionColor}` }} />
              {collectionLabel}
            </div>
            <div style={{ fontSize: "10px", fontFamily: "'Share Tech Mono', monospace", color: T.textDim, textAlign: "right" }}>
              <div>{new Date().toLocaleDateString()}</div>
              <div style={{ color: T.accent }}>{new Date().toLocaleTimeString()}</div>
            </div>
            <StatusBadge level={level} color={color} />
          </div>
        </div>
        {quitError && (
          <div role="alert" style={{ color: T.danger, textAlign: "right", marginBottom: 12 }}>
            {quitError}
          </div>
        )}
        {data.data_quality?.source === "synthetic" && (
          <div role="status" style={{ color: T.warning, textAlign: "right", marginBottom: 12, fontFamily: "'Share Tech Mono', monospace", fontSize: 10 }}>
            DATA QUALITY: SYNTHETIC METRICS — SYSTEM SENSOR UNAVAILABLE
          </div>
        )}
        {collectionState === "stale" && (
          <div role="alert" style={{ color: T.danger, textAlign: "right", marginBottom: 12, fontFamily: "'Share Tech Mono', monospace", fontSize: 10 }}>
            DATA QUALITY: TELEMETRY STALE — LAST SAMPLE {data.collection?.sample_age_seconds?.toFixed(0) ?? "UNKNOWN"}s AGO
          </div>
        )}

        <HostTelemetryPanel />

        <div style={{ color: T.textMuted, fontSize: 10, letterSpacing: "0.14em", marginBottom: 10, fontFamily: "'Share Tech Mono', monospace" }}>
          BACKEND INSTANCE TELEMETRY
        </div>

        {/* TICKER */}
        <TickerBar history={history} color={color} />

        {/* SYSTEM CORE ORB */}
        <SystemCore risk={risk} level={level} color={color} health={health} />

        {/* METRICS */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "16px", marginBottom: "24px" }}>
          <MetricCard
            label="System Health"
            value={`${health.toFixed(1)}%`}
            subtitle="Composite operational status"
            icon="♥"
            tooltip="Composite of CPU, memory, disk, network health"
            alert={health < 80}
            sparkData={history.slice(-20).map(h => h.health)}
            sparkColor={health < 80 ? T.danger : T.success}
          />
          <MetricCard
            label="Anomaly Score"
            value={anomaly.toFixed(3)}
            subtitle={`Risk: ${(risk * 100).toFixed(0)}%`}
            icon="⚠"
            tooltip="ML deviation from baseline behavioral patterns"
            alert={risk > 0.5}
            sparkData={anomalySpark}
            sparkColor={risk > 0.5 ? T.danger : T.warning}
          />
          <MetricCard
            label="System Stability"
            value={`${(stability * 100).toFixed(1)}%`}
            subtitle="Resource stability index"
            icon="◈"
            tooltip="Derived from CPU, memory, disk pressure, anomaly pressure, and recent volatility"
            sparkData={history.slice(-20).map(point => point.stability * 100)}
            sparkColor={T.primary}
          />
          <MetricCard
            label="AI Decision"
            value={decision?.action || "MONITORING"}
            subtitle={`Confidence: ${((decision?.confidence || 0) * 100).toFixed(0)}%`}
            icon="▸"
            tooltip="Latest autonomous action by cognitive engine"
          />
        </div>

        <Suspense fallback={<div role="status">Loading management panels…</div>}>
          <DeviceManagement />
          <NotificationPreferences />
        </Suspense>

        <Section
          title="Long-Term Telemetry"
          subtitle="Hourly rollups · last 7 days"
          id="telemetry"
        >
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12 }}>
            <MetricCard
              label="Samples Covered"
              value={rollupSamples ? rollupSamples.toLocaleString() : "—"}
              subtitle={rollupStart && rollupEnd
                ? `${new Date(rollupStart * 1000).toLocaleDateString()} – ${new Date(rollupEnd * 1000).toLocaleDateString()}`
                : "Waiting for telemetry"}
              icon="◷"
              tooltip="Number of raw samples represented by hourly rollups"
            />
            <MetricCard
              label="7-Day Avg Health"
              value={rollupHealth == null ? "—" : `${rollupHealth.toFixed(1)}%`}
              subtitle="Weighted by sample count"
              icon="♥"
              tooltip="Average health across available hourly telemetry"
              alert={rollupHealth != null && rollupHealth < 80}
            />
            <MetricCard
              label="7-Day Avg Anomaly"
              value={rollupAnomaly == null ? "—" : rollupAnomaly.toFixed(3)}
              subtitle="Weighted by sample count"
              icon="⚠"
              tooltip="Average anomaly score across available hourly telemetry"
              alert={rollupAnomaly != null && rollupAnomaly > 0.5}
            />
            <MetricCard
              label="Coverage"
              value={data.collection?.gap_count?.toString() ?? "0"}
              subtitle="Collection gaps detected"
              icon="⌁"
              tooltip="Number of gaps longer than three polling intervals"
              alert={(data.collection?.gap_count ?? 0) > 0}
            />
            <MetricCard
              label="Model Quality"
              value={data.model_quality?.status?.toUpperCase() ?? "UNKNOWN"}
              subtitle={`${data.model_quality?.elevated_drift_devices ?? 0} drifted · ${data.model_quality?.rollback_available ? "rollback ready" : "no prior version"}`}
              icon="∿"
              tooltip={`Model ${data.model_quality?.model_version ?? "unknown"} · ${data.model_quality?.model_source ?? "unknown"} · ${data.model_quality?.rollback_policy ?? "unknown"}`}
              alert={data.model_quality?.status === "degraded"}
            />
          </div>
        </Section>

        {predictionAccuracy?.available && (
          <Section
            title="Prediction Performance"
            subtitle="Measured against recorded outcomes"
            accentColor={T.primary}
          >
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 14, alignItems: "stretch" }}>
              <div style={{
                position: "relative",
                overflow: "hidden",
                padding: "18px 20px",
                borderRadius: 6,
                border: `1px solid ${accuracyPercent != null && accuracyPercent >= 80 ? T.success : T.primary}40`,
                background: "linear-gradient(135deg, rgba(74,127,255,0.16), rgba(0,212,255,0.04))",
              }}>
                <div style={{ color: T.textMuted, fontSize: 10, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace" }}>
                  VERIFIED ACCURACY
                </div>
                <div style={{ color: accuracyPercent != null && accuracyPercent >= 80 ? T.success : T.text, fontSize: 36, fontWeight: 700, fontFamily: "'Rajdhani', sans-serif", margin: "8px 0 2px" }}>
                  {accuracyPercent == null ? "—" : `${accuracyPercent.toFixed(1)}%`}
                </div>
                <div style={{ color: T.textDim, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                  {predictionAccuracy.resolved_predictions ?? 0} outcomes measured
                </div>
                <div style={{ height: 4, marginTop: 14, borderRadius: 4, background: "rgba(255,255,255,0.08)" }}>
                  <div style={{ height: "100%", width: `${Math.min(100, Math.max(0, accuracyPercent ?? 0))}%`, borderRadius: 4, background: accuracyPercent != null && accuracyPercent >= 80 ? T.success : T.primary, transition: "width 0.5s ease" }} />
                </div>
              </div>
              <MetricCard
                label="Lead Time"
                value={leadTimeMinutes == null ? "—" : `${leadTimeMinutes.toFixed(1)}m`}
                subtitle="Average warning"
                icon="◷"
                tooltip="Average time between a prediction and its recorded outcome"
              />
              <MetricCard
                label="False Alarms"
                value={String(predictionAccuracy.false_positives ?? 0)}
                subtitle={`${predictionAccuracy.incorrect_predictions ?? 0} incorrect outcomes`}
                icon="⚠"
                tooltip="Predictions marked incorrect by an operator"
                alert={(predictionAccuracy.false_positives ?? 0) > 0}
              />
              <MetricCard
                label="Still Tracking"
                value={String(predictionAccuracy.active_predictions ?? 0)}
                subtitle="Active predictions"
                icon="◎"
                tooltip="Predictions waiting for an outcome"
              />
              <MetricCard
                label="Prevented"
                value={String(predictionAccuracy.prevented_predictions ?? 0)}
                subtitle={predictionAccuracy.prevention_rate == null
                  ? "Verified prevention outcomes"
                  : `${(predictionAccuracy.prevention_rate * 100).toFixed(1)}% of outcomes`}
                icon="✓"
                tooltip="Predictions followed by a verified preventive intervention"
              />
              <MetricCard
                label="Baseline Precision"
                value={predictionAccuracy.baseline?.precision == null
                  ? "—"
                  : `${(predictionAccuracy.baseline.precision * 100).toFixed(1)}%`}
                subtitle="Static risk threshold"
                icon="Δ"
                tooltip="Precision from a fixed 0.8 risk threshold, used to measure whether learned predictions add value"
              />
            </div>
          </Section>
        )}

        {visibleIncidents.length > 0 && (
          <Section
            title="Incident Timeline"
            subtitle="Evidence reconstructed from the monitoring window"
            accentColor={T.danger}
            id="incidents"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {visibleIncidents.slice(0, 3).map((incident) => (
                <div
                  key={incident.incident_id ?? `${incident.type}-${incident.occurred_at}`}
                  style={{
                    padding: "16px 18px",
                    borderRadius: 6,
                    border: `1px solid ${T.danger}35`,
                    background: "linear-gradient(90deg, rgba(255,51,102,0.10), rgba(10,20,50,0.24))",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
                    <div>
                      <div style={{ color: T.danger, fontSize: 13, fontWeight: 700, letterSpacing: "0.08em", fontFamily: "'Rajdhani', sans-serif" }}>
                        {incident.type ?? "SYSTEM INCIDENT"}
                      </div>
                      <div style={{ color: T.textMuted, fontSize: 10, marginTop: 3 }}>
                        {incident.description ?? "Recorded system incident"}
                      </div>
                    </div>
                    <div style={{ color: T.textDim, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                      {incident.occurred_str ?? "TIME UNKNOWN"}
                    </div>
                  </div>
                  {incident.incident_id && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
                      <button
                        type="button"
                        onClick={() => void openIncidentReplay(incident.incident_id!)}
                        disabled={incidentReplayBusy === incident.incident_id}
                        style={headerActionStyle}
                      >
                        {incidentReplayBusy === incident.incident_id ? "Loading replay..." : "Open evidence replay"}
                      </button>
                      <select
                        aria-label={`Status for incident ${incident.incident_id}`}
                        value={incident.status ?? "open"}
                        onChange={(event) => void updateIncidentWorkflow(incident.incident_id!, { status: event.target.value as "open" | "investigating" | "resolved" })}
                        disabled={incidentWorkflowBusy === incident.incident_id}
                        style={{ ...headerActionStyle, padding: "8px 7px", background: T.bg }}
                      >
                        <option value="open">OPEN</option>
                        <option value="investigating">INVESTIGATING</option>
                        <option value="resolved">RESOLVED</option>
                      </select>
                      <input
                        aria-label={`Assignee for incident ${incident.incident_id}`}
                        value={incidentAssigneeDrafts[incident.incident_id] ?? incident.assignee ?? ""}
                        onChange={(event) => setIncidentAssigneeDrafts((current) => ({ ...current, [incident.incident_id!]: event.target.value }))}
                        onBlur={() => {
                          const assignee = incidentAssigneeDrafts[incident.incident_id!];
                          if (assignee !== undefined && assignee !== (incident.assignee ?? "")) {
                            void updateIncidentWorkflow(incident.incident_id!, { assignee });
                          }
                        }}
                        placeholder="ASSIGNEE"
                        style={{ ...headerActionStyle, width: 120, padding: "8px 7px", color: T.text, background: T.bg }}
                      />
                    </div>
                  )}
                  {incident.incident_id && (
                    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                      <input
                        aria-label={`Add note to incident ${incident.incident_id}`}
                        value={incidentNoteDrafts[incident.incident_id!] ?? ""}
                        onChange={(event) => setIncidentNoteDrafts((current) => ({ ...current, [incident.incident_id!]: event.target.value }))}
                        placeholder="ADD OPERATOR NOTE"
                        maxLength={2000}
                        style={{ ...headerActionStyle, flex: 1, minWidth: 0, color: T.text, background: T.bg }}
                      />
                      <button
                        type="button"
                        disabled={incidentWorkflowBusy === incident.incident_id || !(incidentNoteDrafts[incident.incident_id!] ?? "").trim()}
                        onClick={() => void updateIncidentWorkflow(incident.incident_id!, { note: incidentNoteDrafts[incident.incident_id!].trim() })}
                        style={{ ...headerActionStyle, color: T.success }}
                      >
                        ADD NOTE
                      </button>
                    </div>
                  )}
                  {incident.notes && incident.notes.length > 0 && (
                    <div style={{ marginBottom: 12, color: T.textMuted, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                      {incident.notes.slice(-3).map((note, index) => (
                        <div key={`${note.created_at}-${index}`} style={{ padding: "5px 0", borderBottom: `1px solid ${T.border}` }}>
                          {note.text}
                        </div>
                      ))}
                    </div>
                  )}
                    {incident.likely_contributors && incident.likely_contributors.length > 0 && (
                      <div style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 4, background: "rgba(255,176,32,0.08)", border: `1px solid ${T.warning}35` }}>
                        <div style={{ color: T.warning, fontSize: 9, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace", marginBottom: 7 }}>
                          POSSIBLE CONTRIBUTORS · EVIDENCE-BASED, NOT PROOF OF CAUSE
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          {incident.likely_contributors.map((process, index) => (
                              <div key={`${process.pid ?? process.name}-${index}`} style={{ color: T.text, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }} title={process.explanation}>
                              <strong>{process.name ?? "unknown"}</strong>
                              <span style={{ color: T.textMuted }}> · CPU {(process.recent_cpu_percent ?? 0).toFixed(1)}% · memory {(process.recent_memory_percent ?? 0).toFixed(1)}%</span>
                              {process.memory_risk && process.memory_risk !== "normal" && (
                                <span style={{ color: process.memory_risk === "high" ? T.danger : T.warning }}> · {process.memory_risk.toUpperCase()} MEMORY RISK</span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {incident.timeline && incident.timeline.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                      {incident.timeline.slice(-6).map((entry, index) => (
                        <div
                          key={`${entry.time_str}-${entry.event}-${index}`}
                          style={{ display: "grid", gridTemplateColumns: "72px 10px minmax(0, 1fr)", gap: 8, alignItems: "center", fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}
                        >
                          <span style={{ color: T.textDim, textAlign: "right" }}>
                            {entry.t_minus_mins == null ? "—" : entry.t_minus_mins === 0 ? "NOW" : `-${entry.t_minus_mins}m`}
                          </span>
                          <span style={{ width: 7, height: 7, borderRadius: "50%", background: entry.significance === "incident" ? T.danger : T.accent, boxShadow: `0 0 8px ${entry.significance === "incident" ? T.danger : T.accent}` }} />
                          <span style={{ color: entry.significance === "incident" ? T.danger : T.text }}>
                            {entry.event ?? "Signal recorded"}
                            {entry.value != null && <span style={{ color: T.textDim }}> · {entry.value}{entry.unit ?? ""}</span>}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ color: T.textDim, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                      Timeline evidence is still being reconstructed.
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        {incidentReplay && (
          <Section
            title="Evidence Replay"
            subtitle={`${incidentReplay.replay?.reconstruction ?? "recorded"} incident evidence`}
            accentColor={T.accent}
            id="replay"
          >
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ color: T.text, fontSize: 12 }}>
                {incidentReplay.replay?.evidence_count ?? incidentReplay.timeline?.length ?? 0} evidence points reconstructed.
              </div>
              {incidentReplay.replay?.evidence_text && (
                <pre style={{ margin: 0, padding: 12, whiteSpace: "pre-wrap", color: T.textMuted, background: "rgba(0,0,0,0.2)", borderRadius: 4, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                  {incidentReplay.replay.evidence_text}
                </pre>
              )}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                <div style={{ padding: 12, border: `1px solid ${T.warning}35`, borderRadius: 4 }}>
                  <div style={{ color: T.warning, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>INTERVENTION OUTCOME</div>
                  <div style={{ color: T.text, marginTop: 6 }}>{incidentReplay.replay?.outcome?.status ?? "unrecorded"}</div>
                  <div style={{ color: T.textMuted, fontSize: 10, marginTop: 4 }}>{incidentReplay.replay?.outcome?.note}</div>
                </div>
                <div style={{ padding: 12, border: `1px solid ${T.primary}35`, borderRadius: 4 }}>
                  <div style={{ color: T.primary, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>COUNTERFACTUAL</div>
                  <div style={{ color: T.text, marginTop: 6 }}>{incidentReplay.replay?.counterfactual?.status ?? "unavailable"}</div>
                  <div style={{ color: T.textMuted, fontSize: 10, marginTop: 4 }}>{incidentReplay.replay?.counterfactual?.note}</div>
                </div>
              </div>
              <div style={{ display: "grid", gap: 7 }}>
                {(incidentReplay.timeline ?? []).map((entry, index) => (
                  <div key={`${entry.time_str}-${entry.event}-${index}`} style={{ display: "grid", gridTemplateColumns: "72px 10px minmax(0, 1fr)", gap: 8, alignItems: "center", fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                    <span style={{ color: T.textDim, textAlign: "right" }}>{entry.t_minus_mins == null ? "—" : entry.t_minus_mins === 0 ? "NOW" : `-${entry.t_minus_mins}m`}</span>
                    <span style={{ width: 7, height: 7, borderRadius: "50%", background: entry.significance === "incident" ? T.danger : T.accent }} />
                    <span style={{ color: entry.significance === "incident" ? T.danger : T.text }}>{entry.event ?? "Signal recorded"}</span>
                  </div>
                ))}
              </div>
            </div>
          </Section>
        )}

        {/* MAIN GRID */}
        <div id="overview" className="cvis-dashboard-grid">

          {/* LEFT COLUMN */}
          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

            <Section title="Performance Timeline" subtitle="40-point rolling window · 500ms resolution">
              <div style={{ height: "200px", width: "100%", minWidth: 0 }}>
                <ResponsiveContainer
                  width="100%"
                  height="100%"
                  minWidth={0}
                  initialDimension={{ width: 400, height: 200 }}
                >
                  <AreaChart data={history} margin={{ left: 0, right: 8, top: 10, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gCpu" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#00d4ff" stopOpacity={0.5} />
                        <stop offset="100%" stopColor="#00d4ff" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="gMem" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={T.primary} stopOpacity={0.4} />
                        <stop offset="100%" stopColor={T.primary} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="gAno" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={color} stopOpacity={0.45} />
                        <stop offset="100%" stopColor={color} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#0f2a44" vertical={false} />
                    <XAxis
                      dataKey="time"
                      type="number"
                      scale="time"
                      domain={["auto", "auto"]}
                      tickFormatter={t => new Date(t).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      stroke={T.textDim}
                      fontSize={9}
                      tick={{ fontFamily: "'Share Tech Mono', monospace" }}
                      tickCount={5}
                    />
                    <YAxis stroke={T.textDim} fontSize={9} tick={{ fontFamily: "'Share Tech Mono', monospace" }} domain={[0, 100]} />
                    <Tooltip content={<ChartTooltip />} />
                    <Area type="monotone" dataKey="cpu" stroke={T.accent} fill="url(#gCpu)" strokeWidth={2} dot={false} isAnimationActive={true} animationDuration={400} />
                    <Area type="monotone" dataKey="memory" stroke={T.primary} fill="url(#gMem)" strokeWidth={1.5} dot={false} isAnimationActive={true} animationDuration={400} />
                    <Area type="monotone" dataKey="anomaly" stroke={color} fill="url(#gAno)" strokeWidth={2} dot={false} isAnimationActive={true} animationDuration={400} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div style={{ marginTop: "12px", display: "flex", gap: "20px", fontSize: "10px", fontFamily: "'Share Tech Mono', monospace" }}>
                {[{ color: T.accent, label: "CPU LOAD" }, { color: T.primary, label: "MEMORY" }, { color, label: "ANOMALY" }].map((l, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <div style={{ width: "16px", height: "2.5px", background: l.color, borderRadius: "1px", boxShadow: `0 0 6px ${l.color}` }} />
                    <span style={{ color: T.textMuted }}>{l.label}</span>
                  </div>
                ))}
              </div>
            </Section>

            {/* Health Check History */}
            <Section title="Health Check History" subtitle="Last 30 check intervals">
              <UptimeDots history={history} />
              <div style={{ marginTop: "10px", display: "flex", justifyContent: "space-between", fontSize: "10px", fontFamily: "'Share Tech Mono', monospace", color: T.textDim }}>
                <span>30 intervals ago</span>
                <span style={{ color: T.success }}>CURRENT HEALTH {health.toFixed(1)}%</span>
                <span>now</span>
              </div>
            </Section>

            {/* Future State Projection */}
            <Section
              title="Future State Projection"
              subtitle={`AI forecast · next ${forecast.points?.length ? Math.max(...forecast.points.map(p => p.t ?? 0)) : 60} min`}
              alert={forecast.peak_risk?.toUpperCase() === "CRITICAL"}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "11px", fontFamily: "'Share Tech Mono', monospace" }}>
                {[
                  {
                    label: forecast.points?.length
                      ? `✓ CPU FORECAST: ${forecast.points[forecast.points.length - 1]?.cpu?.toFixed(1) ?? "—"}% AT +${forecast.points[forecast.points.length - 1]?.t ?? "—"} MIN`
                      : "… WAITING FOR FORECAST DATA",
                    ok: forecast.peak_risk?.toUpperCase() !== "CRITICAL",
                  },
                  {
                    label: forecast.direction
                      ? `◈ TREND: ${forecast.direction}`
                      : "◈ TREND: —",
                    ok: forecast.direction?.toUpperCase() !== "DECLINING",
                  },
                  {
                    label: forecast.peak_risk
                      ? `◈ PEAK RISK: ${forecast.peak_risk.toUpperCase()} · CONFIDENCE: ${forecast.confidence !== undefined ? (forecast.confidence * 100).toFixed(0) : "—"}%`
                      : "◈ PEAK RISK: —",
                    highlight: true,
                  },
                ].map((item, i) => (
                  <div key={i} style={{
                    padding: "10px 12px", borderRadius: "4px",
                    background: item.highlight ? "rgba(0,212,255,0.05)" : item.ok ? "rgba(0,255,157,0.04)" : "rgba(255,51,102,0.06)",
                    border: `1px solid ${item.highlight ? T.accent + "30" : item.ok ? T.success + "30" : T.danger + "30"}`,
                    color: item.highlight ? T.accent : item.ok ? T.success : T.danger,
                    fontWeight: item.highlight ? 700 : 400,
                  }}>
                    {item.label}
                  </div>
                ))}
              </div>
            </Section>


            {/* Live Cognitive Predictions */}
            <Section
              title="Predicted Events"
              subtitle="Live cognitive failure forecast"
              alert={visiblePredictions.some((p) => String(p.severity).toUpperCase() === "CRITICAL")}
              accentColor={T.accent}
            >
              {visiblePredictions.length === 0 ? (
                <div style={{
                  padding: "14px",
                  borderRadius: "4px",
                  background: "rgba(0,0,0,0.25)",
                  border: `1px solid ${T.border}`,
                  color: T.textDim,
                  fontSize: "11px",
                  fontFamily: "'Share Tech Mono', monospace",
                }}>
                  NO ACTIVE PREDICTIONS
                </div>
              ) : (
                <div style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  fontFamily: "'Share Tech Mono', monospace",
                }}>
                  {visiblePredictions.map((prediction) => {
                    const severity = String(prediction.severity || "LOW").toUpperCase();
                    const severityColor =
                      severity === "CRITICAL" ? T.danger :
                      severity === "MEDIUM" ? T.warning :
                      T.accent;

                    const busy = predictionBusy === prediction.id;

                    return (
                      <div
                        key={prediction.id}
                        style={{
                          padding: "11px 12px",
                          borderRadius: "4px",
                          background: "rgba(0,0,0,0.28)",
                          border: `1px solid ${severityColor}35`,
                          borderLeft: `3px solid ${severityColor}`,
                        }}
                      >
                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "8px",
                          marginBottom: "6px",
                        }}>
                          <span style={{
                            color: severityColor,
                            fontWeight: 700,
                            fontSize: "11px",
                          }}>
                            {String(prediction.type || "EVENT")}
                          </span>

                          <span style={{
                            color: T.textDim,
                            fontSize: "10px",
                          }}>
                            ETA {Number(prediction.eta_minutes || 0).toFixed(0)} MIN
                          </span>
                        </div>

                        <div style={{
                          color: T.text,
                          fontSize: "11px",
                          lineHeight: "1.5",
                          marginBottom: "7px",
                        }}>
                          {prediction.message || "Predicted system event"}
                        </div>

                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "8px",
                          marginBottom: "8px",
                        }}>
                          <span style={{
                            color: prediction.trustworthy === false ? T.warning : T.success,
                            fontSize: "10px",
                            fontWeight: 700,
                          }}>
                            CONFIDENCE: {Number(prediction.confidence || 0).toFixed(0)}%
                          </span>

                          <span style={{
                            color: T.textDim,
                            fontSize: "9px",
                          }}>
                            {prediction.trustworthy === false ? "LEARNING SIGNAL" : "TRUSTED"}
                          </span>
                        </div>

                        {prediction.action && (
                          <div style={{
                            color: T.textDim,
                            fontSize: "10px",
                            lineHeight: "1.5",
                            marginBottom: "8px",
                          }}>
                            ACTION: {prediction.action}
                          </div>
                        )}

                        <div style={{
                          display: "flex",
                          gap: "6px",
                        }}>
                          {!prediction.acknowledged && (
                            <button
                              disabled={busy}
                              onClick={async () => {
                                try {
                                  setPredictionBusy(prediction.id);
                                  await acknowledgeCognitivePrediction(prediction.id);
                                  const data = await fetchCognitivePredictions();
                                  setCognitivePredictions(Array.isArray(data) ? data : []);
                                } catch (error) {
                                  console.error("Prediction acknowledge failed:", error);
                                } finally {
                                  setPredictionBusy(null);
                                }
                              }}
                              style={{
                                flex: 1,
                                padding: "6px 8px",
                                borderRadius: "3px",
                                border: `1px solid ${T.accent}50`,
                                background: "transparent",
                                color: T.accent,
                                cursor: busy ? "wait" : "pointer",
                                fontFamily: "'Share Tech Mono', monospace",
                                fontSize: "9px",
                              }}
                            >
                              ACKNOWLEDGE
                            </button>
                          )}

                          <button
                            disabled={busy}
                            onClick={async () => {
                              try {
                                setPredictionBusy(prediction.id);
                                await resolveCognitivePrediction(prediction.id, true, true);
                                const data = await fetchCognitivePredictions();
                                setCognitivePredictions(Array.isArray(data) ? data : []);
                              } catch (error) {
                                console.error("Prediction resolve failed:", error);
                              } finally {
                                setPredictionBusy(null);
                              }
                            }}
                            style={{
                              flex: 1,
                              padding: "6px 8px",
                              borderRadius: "3px",
                              border: `1px solid ${T.success}50`,
                              background: "transparent",
                              color: T.success,
                              cursor: busy ? "wait" : "pointer",
                              fontFamily: "'Share Tech Mono', monospace",
                              fontSize: "9px",
                            }}
                          >
                          PREVENTED
                          </button>

                          <button
                            disabled={busy}
                            onClick={async () => {
                              try {
                                setPredictionBusy(prediction.id);
                                await resolveCognitivePrediction(prediction.id, false);
                                const data = await fetchCognitivePredictions();
                                setCognitivePredictions(Array.isArray(data) ? data : []);
                              } catch (error) {
                                console.error("Prediction resolve failed:", error);
                              } finally {
                                setPredictionBusy(null);
                              }
                            }}
                            style={{
                              flex: 1,
                              padding: "6px 8px",
                              borderRadius: "3px",
                              border: `1px solid ${T.danger}50`,
                              background: "transparent",
                              color: T.danger,
                              cursor: busy ? "wait" : "pointer",
                              fontFamily: "'Share Tech Mono', monospace",
                              fontSize: "9px",
                            }}
                          >
                            INCORRECT
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Section>

            {/* Signal Radar */}
            <Section title="System Signal Map" subtitle="Multimodal state radar">
              <div style={{ height: "210px", width: "100%", minWidth: 0 }}>
                <ResponsiveContainer
                  width="100%"
                  height="100%"
                  minWidth={0}
                  initialDimension={{ width: 380, height: 210 }}
                >
                  <RadarChart data={radarData}>
                    <PolarGrid stroke={T.border} />
                    <PolarAngleAxis dataKey="subject" stroke={T.textMuted} fontSize={10} tick={{ fontFamily: "'Share Tech Mono', monospace" }} />
                    <Radar dataKey="value" stroke={color} fill={color} fillOpacity={0.18} strokeWidth={2} />
                  </RadarChart>
                </ResponsiveContainer>
              </div>
              <div style={{ marginTop: "8px", fontSize: "10px", color: T.textDim, textAlign: "center", fontFamily: "'Share Tech Mono', monospace" }}>
                IMBALANCE: {risk > 0.5 ? "HIGH VARIANCE DETECTED" : "BALANCED STATE"}
              </div>
            </Section>
          </div>

          {/* MIDDLE COLUMN */}
          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

            {/* Resource Monitor */}
            <Section title="Resource Monitor" subtitle="Live subsystem utilization">
              <DataBar value={lastHistory.cpu} color={T.accent} label="CPU CORES" />
              <DataBar value={lastHistory.memory} color={T.primary} label="MEMORY" />
              <DataBar value={lastHistory.disk} color={T.success} label="DISK I/O" />
              <DataBar value={lastHistory.network} color={T.warning} label="NETWORK" />
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 10, color: T.textDim, fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
                <span>IN {formatRate(data.network_recv_bytes_per_sec ?? 0)}</span>
                <span>OUT {formatRate(data.network_sent_bytes_per_sec ?? 0)}</span>
              </div>
              {data.system_identity && (
                <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", gap: 10, color: T.textDim, fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
                  <span>{data.system_identity.platform ?? "UNKNOWN"} {data.system_identity.platform_release ?? ""}</span>
                  <span>{data.system_identity.logical_cpu_count ?? 0} LOGICAL CORES</span>
                </div>
              )}
              <div style={{ marginTop: "14px" }}>
                <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", marginBottom: "6px", display: "flex", justifyContent: "space-between" }}>
                  <span>RISK FIELD</span>
                  <span style={{ color }}>LEVEL: {level}</span>
                </div>
                <div style={{ height: "10px", borderRadius: "2px", background: "rgba(0,0,0,0.4)", overflow: "hidden", position: "relative" }}>
                  <div style={{
                    width: `${risk * 100}%`, height: "100%",
                    background: `linear-gradient(90deg, ${T.success}, ${T.warning}, ${color})`,
                    boxShadow: `0 0 16px ${color}80`,
                    transition: "width 0.8s cubic-bezier(0.4,0,0.2,1)",
                  }} />
                  {[25, 50, 75].map(tick => (
                    <div key={tick} style={{ position: "absolute", top: 0, left: `${tick}%`, width: "1px", height: "100%", background: "rgba(255,255,255,0.1)" }} />
                  ))}
                </div>
                <div style={{ fontSize: "10px", color, fontFamily: "'Share Tech Mono', monospace", marginTop: "4px" }}>
                  {(risk * 100).toFixed(1)}%
                </div>
              </div>
            </Section>

            <Section title="Process Contributors" subtitle="Top live CPU and memory consumers">
              {data.memory_pressure_forecast && data.memory_pressure_forecast.status !== "warming_up" && (
                <div style={{ marginBottom: 14, padding: "10px 12px", borderRadius: 4, border: `1px solid ${data.memory_pressure_forecast.status === "critical" ? T.danger : data.memory_pressure_forecast.status === "elevated" ? T.warning : T.border}`, background: data.memory_pressure_forecast.status === "critical" ? "rgba(255,51,102,0.10)" : "rgba(255,176,32,0.06)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ color: data.memory_pressure_forecast.status === "critical" ? T.danger : data.memory_pressure_forecast.status === "elevated" ? T.warning : T.success, fontSize: 9, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace" }}>
                      MEMORY FORECAST · {(data.memory_pressure_forecast.status ?? "unknown").toUpperCase()}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowMemoryDetails(value => !value)}
                      style={{ background: "transparent", border: `1px solid ${T.border}`, borderRadius: 3, color: T.textMuted, cursor: "pointer", fontSize: 9, padding: "3px 7px", fontFamily: "'Share Tech Mono', monospace" }}
                    >
                      {showMemoryDetails ? "HIDE DETAILS" : "WHY?"}
                    </button>
                  </div>
                  <div style={{ color: T.text, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                    {data.memory_pressure_forecast.explanation}
                  </div>
                  {data.memory_pressure_forecast.minutes_to_90_percent != null && (
                    <div style={{ color: T.textMuted, fontSize: 10, marginTop: 5, fontFamily: "'Share Tech Mono', monospace" }}>
                      Estimated time to 90% host memory: {data.memory_pressure_forecast.minutes_to_90_percent.toFixed(1)} minutes
                    </div>
                  )}
                  {showMemoryDetails && (
                    <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px solid ${T.border}`, color: T.textMuted, fontSize: 9, lineHeight: 1.6, fontFamily: "'Share Tech Mono', monospace" }}>
                      <div>Current host memory: {data.memory_pressure_forecast.current_percent?.toFixed(1) ?? "—"}%</div>
                      <div>Observed rate: {data.memory_pressure_forecast.rate_percent_per_minute?.toFixed(2) ?? "—"} percentage points/min</div>
                      <div>Suspected process: {data.memory_pressure_forecast.likely_process?.name ?? "No single process identified"}</div>
                      <div style={{ color: T.textDim, marginTop: 4 }}>This is evidence for investigation, not proof that the process caused or will cause a crash.</div>
                    </div>
                  )}
                </div>
              )}
              {topCpuProcesses.length === 0 && topMemoryProcesses.length === 0 ? (
                <div style={{ color: T.textDim, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                  Process telemetry is unavailable or still warming up.
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
                  <div>
                    <div style={{ color: T.accent, fontSize: 9, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace", marginBottom: 8 }}>
                      CPU PRESSURE
                    </div>
                    {topCpuProcesses.slice(0, 5).map((process, index) => (
                      <div key={`cpu-${process.pid ?? process.name}-${index}`} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0", borderBottom: `1px solid ${T.border}`, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                        <span style={{ color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {process.name ?? "unknown"}
                        </span>
                        <span style={{ color: process.cpu_percent && process.cpu_percent > 80 ? T.danger : T.textMuted, flexShrink: 0 }}>
                          {(process.cpu_percent ?? 0).toFixed(1)}%
                        </span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div style={{ color: T.primary, fontSize: 9, letterSpacing: "0.12em", fontFamily: "'Share Tech Mono', monospace", marginBottom: 8 }}>
                      MEMORY PRESSURE
                    </div>
                    {topMemoryProcesses.slice(0, 5).map((process, index) => (
                      <div key={`memory-${process.pid ?? process.name}-${index}`} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0", borderBottom: `1px solid ${T.border}`, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                        <span style={{ color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {process.name ?? "unknown"}
                        </span>
                        <span style={{ color: process.memory_percent && process.memory_percent > 10 ? T.warning : T.textMuted, flexShrink: 0 }}>
                          {(process.memory_percent ?? 0).toFixed(1)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Section>

            {/* AI Reasoning */}
            <Section id="decisions" title="AI Reasoning Engine" subtitle="Autonomous decision core" alert={risk > 0.7} accentColor={color}>
              <div style={{ background: "rgba(0,0,0,0.35)", padding: "14px", borderRadius: "4px", marginBottom: "14px", border: `1px solid ${T.border}` }}>
                <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", marginBottom: "6px" }}>ACTIVE DECISION</div>
                <div style={{ fontSize: "22px", fontWeight: 700, color: T.accent, marginBottom: "10px", fontFamily: "'Rajdhani', sans-serif", letterSpacing: "0.05em" }}>
                  {decision?.action || "SYSTEM MONITORING"}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", fontSize: "11px", fontFamily: "'Share Tech Mono', monospace" }}>
                  <div><div style={{ color: T.textDim, marginBottom: "3px" }}>CONFIDENCE</div><div style={{ color: T.success, fontWeight: 700 }}>{((decision?.confidence || 0) * 100).toFixed(1)}%</div></div>
                  <div><div style={{ color: T.textDim, marginBottom: "3px" }}>PRIORITY</div><div style={{ color: T.warning, fontWeight: 700 }}>{decision?.risk_level || decision?.priority || "NORMAL"}</div></div>
                </div>
              </div>
              <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", marginBottom: "6px" }}>CONFIDENCE FIELD</div>
              <div style={{ height: "8px", borderRadius: "2px", background: "rgba(0,0,0,0.4)", overflow: "hidden", marginBottom: "14px" }}>
                <div style={{ width: `${(decision?.confidence || 0) * 100}%`, height: "100%", background: `linear-gradient(90deg, ${T.success}, ${T.accent})`, boxShadow: `0 0 12px ${T.success}80`, transition: "width 0.8s ease", borderRadius: "2px" }} />
              </div>
              <div style={{ fontSize: "10px", color: T.textDim, fontFamily: "'Share Tech Mono', monospace", marginBottom: "6px" }}>ROOT CAUSE ANALYSIS</div>
              <div style={{ background: "rgba(0,0,0,0.25)", padding: "12px", borderRadius: "4px", fontSize: "11px", color: T.text, lineHeight: "1.7", fontFamily: "'Share Tech Mono', monospace", borderLeft: `2px solid ${color}` }}>
                {decisionRootCause || "No anomalies detected — system operating within baseline parameters."}
              </div>
            </Section>

            {/* Causal Chain */}
            <Section title="Causal Correlation" subtitle="Backend causal analysis">
              <div style={{ fontSize: "11px", fontFamily: "'Share Tech Mono', monospace" }}>
                <div style={{
                  padding: "10px 12px",
                  background: "rgba(0,0,0,0.3)",
                  borderRadius: "4px",
                  borderLeft: `2px solid ${decisionRootCause ? T.warning : T.textDim}`,
                  marginBottom: "10px",
                }}>
                  <div style={{ color: T.textDim, marginBottom: "5px" }}>
                    PRIMARY CAUSE
                  </div>
                  <div style={{ color: decisionRootCause ? T.warning : T.text, fontWeight: 700 }}>
                    {decisionRootCause ||
                      "NO CAUSAL RELATIONSHIP IDENTIFIED"}
                  </div>
                </div>

                <div style={{
                  padding: "10px 12px",
                  background: "rgba(0,0,0,0.3)",
                  borderRadius: "4px",
                  borderLeft: `2px solid ${T.accent}`,
                }}>
                  → DECISION: <span style={{ color: T.accent, fontWeight: 700 }}>
                    {decision?.action || "MONITOR"}
                  </span>
                </div>
              </div>
            </Section>

            {/* Learned Patterns */}
            <Section title="Learned Patterns" subtitle="Historical intelligence database">
              <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
                {learnedPatterns.slice(0, 4).map((p, i) => {
                  const pc = p.trustworthy === false
                    ? T.warning
                    : (p.confidence ?? 0) >= 80
                      ? T.success
                      : T.accent;

                  return (
                    <div key={i} style={{
                      padding: "9px 12px",
                      borderRadius: "4px",
                      background: "rgba(0,0,0,0.2)",
                      borderLeft: `2px solid ${pc}`,
                      fontSize: "11px",
                      fontFamily: "'Share Tech Mono', monospace"
                    }}>
                      <div style={{
                        display: "flex",
                        justifyContent: "space-between",
                        marginBottom: "3px"
                      }}>
                        <span style={{ color: T.text, fontWeight: 600 }}>
                          {p.type ?? "UNKNOWN"}
                        </span>
                        <span style={{ color: pc, fontSize: "10px" }}>
                          {p.confidence != null ? `${p.confidence.toFixed(0)}% CONF.` : "NO CONF."}
                        </span>
                      </div>

                      <div style={{
                        display: "flex",
                        gap: "12px",
                        flexWrap: "wrap",
                        fontSize: "10px",
                        color: T.textDim
                      }}>
                        <span>SEEN: {p.seen ?? 0}</span>
                        <span>PREVENTED: {p.prevented ?? 0}</span>
                        <span>ACCURACY: {p.accuracy != null ? `${p.accuracy.toFixed(1)}%` : "—"}</span>
                        <span>LEAD: {p.lead_time != null ? `${p.lead_time.toFixed(1)}s` : "—"}</span>
                      </div>

                      {p.data_quality && (
                        <div style={{
                          marginTop: "3px",
                          fontSize: "9px",
                          color: T.textDim
                        }}>
                          DATA QUALITY: {p.data_quality.toUpperCase()}
                        </div>
                      )}
                    </div>
                  );
                })}

                {learnedPatterns.length === 0 && (
                  <div style={{
                    padding: "10px 12px",
                    color: T.textDim,
                    fontSize: "10px",
                    fontFamily: "'Share Tech Mono', monospace"
                  }}>
                    NO LEARNED PATTERNS AVAILABLE
                  </div>
                )}
              </div>
            </Section>

            {/* Operator Actions */}
            <Section id="actions" title="Operator Actions" subtitle="Authenticated backend actions">
              <div style={{ display: "flex", flexDirection: "column", gap: "9px" }}>
                {availableActions.map((action) => (
                  <button
                    key={action.id}
                    onClick={() => executeManualAction(action)}
                    disabled={actionLoading !== null}
                    style={{
                      background: actionLoading === action.id
                        ? `${T.accent}20`
                        : `${T.accent}08`,
                      border: `1px solid ${T.accent}40`,
                      borderRadius: "4px",
                      padding: "11px 16px",
                      color: T.accent,
                      fontSize: "12px",
                      fontWeight: 700,
                      cursor: actionLoading !== null ? "wait" : "pointer",
                      fontFamily: "'Rajdhani', sans-serif",
                      letterSpacing: "0.08em",
                      textAlign: "left",
                      opacity: actionLoading !== null && actionLoading !== action.id ? 0.5 : 1,
                      transition: "all 0.2s cubic-bezier(0.4,0,0.2,1)",
                    }}
                  >
                    {actionLoading === action.id ? "◌ EXECUTING..." : `▸ ${action.label}`}
                    <div style={{
                      marginTop: "4px",
                      fontSize: "9px",
                      fontWeight: 400,
                      letterSpacing: "0.02em",
                      color: T.textMuted,
                    }}>
                      {action.description}
                    </div>
                  </button>
                ))}

                {availableActions.length === 0 && !actionsLoaded && !actionError && (
                  <div style={{
                    padding: "10px 12px",
                    color: T.textDim,
                    fontSize: "10px",
                    fontFamily: "'Share Tech Mono', monospace",
                  }}>
                    LOADING ACTION REGISTRY...
                  </div>
                )}

                {availableActions.length === 0 && actionsLoaded && !actionError && (
                  <div style={{
                    padding: "10px 12px",
                    borderRadius: "4px",
                    background: "rgba(0,212,255,0.04)",
                    border: `1px solid ${T.border}`,
                    color: T.textDim,
                    fontSize: "10px",
                    lineHeight: 1.5,
                    fontFamily: "'Share Tech Mono', monospace",
                  }}>
                    No operator actions are available for this account.
                  </div>
                )}

                {actionError && (
                  <div style={{
                    padding: "9px 12px",
                    borderRadius: "4px",
                    background: "rgba(255,51,102,0.07)",
                    border: `1px solid ${T.danger}50`,
                    fontSize: "10px",
                    color: T.danger,
                    fontFamily: "'Share Tech Mono', monospace",
                  }}>
                    ⚠ {actionError}
                  </div>
                )}

                {actionResult && (
                  <div style={{
                    padding: "10px 12px",
                    borderRadius: "4px",
                    background: "rgba(0,212,255,0.05)",
                    border: `1px solid ${T.accent}35`,
                    fontFamily: "'Share Tech Mono', monospace",
                    fontSize: "9px",
                    color: T.textMuted,
                  }}>
                    <div style={{
                      color: T.accent,
                      fontSize: "10px",
                      marginBottom: "7px",
                      letterSpacing: "0.08em",
                    }}>
                      DIAGNOSTIC RESULT · {actionResult.process_count ?? 0} PROCESSES INSPECTED
                    </div>

                    {actionResult.processes?.slice(0, 5).map((process, index) => (
                      <div key={`${process.pid ?? "process"}-${index}`} style={{
                        padding: "5px 0",
                        borderTop: index === 0 ? "none" : `1px solid ${T.border}`,
                      }}>
                        <span style={{ color: T.text }}>
                          {process.name ?? "unknown"}
                        </span>
                        <span> · PID {process.pid ?? "—"}</span>
                        <span> · CPU {process.cpu_percent?.toFixed(1) ?? "—"}%</span>
                        <span> · MEM {process.memory_percent?.toFixed(1) ?? "—"}%</span>
                        <span> · {process.classification ?? "—"}</span>
                      </div>
                    ))}

                    {actionResult.risk && (
                      <div style={{
                        marginTop: "7px",
                        color: T.warning,
                        lineHeight: 1.5,
                      }}>
                        {actionResult.risk}
                      </div>
                    )}

                    {actionResult.note && (
                      <div style={{
                        marginTop: "7px",
                        color: T.success,
                        lineHeight: 1.5,
                      }}>
                        {actionResult.note}
                      </div>
                    )}
                  </div>
                )}

                {manualAction && !actionError && (
                  <div style={{
                    padding: "9px 12px",
                    borderRadius: "4px",
                    background: "rgba(0,255,157,0.07)",
                    border: `1px solid ${T.success}50`,
                    fontSize: "11px",
                    color: T.success,
                    fontFamily: "'Share Tech Mono', monospace",
                    animation: "slideIn 0.3s ease-out",
                  }}>
                    ✓ {manualAction}
                  </div>
                )}
              </div>
            </Section>

            <Section title="Alert Management" subtitle="Active conditions and notification controls">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6, marginBottom: 10 }}>
                <select
                  aria-label="Alert severity filter"
                  value={alertSeverityFilter}
                  onChange={(event) => setAlertSeverityFilter(event.target.value)}
                  style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}`, borderRadius: 3, padding: "6px 5px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}
                >
                  <option value="ALL">ALL SEVERITIES</option>
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="WARNING">WARNING</option>
                  <option value="INFO">INFO</option>
                </select>
                <select
                  aria-label="Alert status filter"
                  value={alertStatusFilter}
                  onChange={(event) => setAlertStatusFilter(event.target.value)}
                  style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}`, borderRadius: 3, padding: "6px 5px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="RESOLVED">RESOLVED</option>
                  <option value="ALL">ALL STATUSES</option>
                </select>
                <select
                  aria-label="Alert time range filter"
                  value={alertTimeFilter}
                  onChange={(event) => setAlertTimeFilter(event.target.value)}
                  style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}`, borderRadius: 3, padding: "6px 5px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}
                >
                  <option value="1h">LAST HOUR</option>
                  <option value="24h">LAST 24 HOURS</option>
                  <option value="168h">LAST 7 DAYS</option>
                  <option value="ALL">ALL TIME</option>
                </select>
                <input
                  aria-label="Alert process filter"
                  value={alertProcessFilter}
                  onChange={(event) => setAlertProcessFilter(event.target.value)}
                  placeholder="PROCESS"
                  style={{ minWidth: 0, background: T.bg, color: T.text, border: `1px solid ${T.border}`, borderRadius: 3, padding: "6px 7px", fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}
                />
              </div>
              {filteredAlerts.length === 0 && alertSuppressions.length === 0 ? (
                <div style={{ color: T.textDim, fontSize: 10, fontFamily: "'Share Tech Mono', monospace" }}>
                  No alerts match the selected filters.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {filteredAlerts.map((alert, index) => {
                    const alertColor = alert.severity === "CRITICAL" ? T.danger : T.warning;
                    return (
                      <button
                        key={alert.id ?? `active-${index}`}
                        type="button"
                        onClick={() => setSelectedAlert(alert)}
                        style={{ textAlign: "left", padding: "9px 10px", borderRadius: 4, border: `1px solid ${T.border}`, borderLeft: `2px solid ${alertColor}`, background: selectedAlert?.id === alert.id ? "rgba(0,212,255,0.08)" : "rgba(0,0,0,0.2)", color: T.text, cursor: "pointer", fontFamily: "'Share Tech Mono', monospace" }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 9 }}>
                          <span style={{ color: alertColor }}>{alert.severity ?? "ALERT"}</span>
                          <span style={{ color: T.textDim }}>{alert.acknowledged_at ? "ACKNOWLEDGED" : "UNACKNOWLEDGED"}</span>
                        </div>
                        <div style={{ color: T.textMuted, fontSize: 10, marginTop: 4 }}>{alert.message}</div>
                        {alert.snoozed_until && (
                          <div style={{ color: T.warning, fontSize: 9, marginTop: 4 }}>
                            Snoozed until {new Date(alert.snoozed_until * 1000).toLocaleTimeString()}
                          </div>
                        )}
                      </button>
                    );
                  })}
                  {alertSuppressions.map((suppression) => (
                    <div key={suppression.process_name} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 10px", borderRadius: 4, border: `1px solid ${T.warning}35`, color: T.warning, fontSize: 9, fontFamily: "'Share Tech Mono', monospace" }}>
                      <span>PROCESS SUPPRESSED: {suppression.process_name} · UNTIL {new Date(suppression.suppressed_until * 1000).toLocaleTimeString()}</span>
                      <button
                        type="button"
                        onClick={() => void unsuppressProcess(suppression.process_name)}
                        style={{ border: `1px solid ${T.warning}55`, borderRadius: 3, background: "transparent", color: T.warning, cursor: "pointer", padding: "4px 6px", fontSize: 8, fontFamily: "'Share Tech Mono', monospace" }}
                      >
                        UNSUPPRESS
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section title="System Events" subtitle="Chronological event log">
              {!eventsLoaded ? (
                <div style={{
                  padding: "14px 12px",
                  color: T.textDim,
                  fontSize: "10px",
                  fontFamily: "'Share Tech Mono', monospace",
                }}>
                  Loading event history...
                </div>
              ) : alertEvents.length === 0 ? (
                <div style={{
                  padding: "14px 12px",
                  borderRadius: "4px",
                  background: "rgba(0,212,255,0.04)",
                  border: `1px solid ${T.border}`,
                  color: T.textDim,
                  fontSize: "10px",
                  lineHeight: 1.5,
                  fontFamily: "'Share Tech Mono', monospace",
                }}>
                  No system events have been recorded yet.
                </div>
              ) : (
                <EventLog
                  events={alertEvents}
                  selectedId={selectedAlert?.id}
                  onSelect={setSelectedAlert}
                />
              )}
              {selectedAlert?.id && (
                <AlertDetails
                  event={selectedAlert}
                  acknowledged={Boolean(acknowledgedAlerts[selectedAlert.id])}
                  snoozedUntil={snoozedAlerts[selectedAlert.id]}
                  suppressedProcess={
                    typeof selectedAlert.metrics?.memory_forecast_process === "string" &&
                    suppressedProcesses[selectedAlert.metrics.memory_forecast_process]
                      ? selectedAlert.metrics.memory_forecast_process
                      : undefined
                  }
                  onAcknowledge={() => acknowledgeAlert(selectedAlert.id!)}
                  onSnooze={() => snoozeAlert(selectedAlert.id!)}
                  onUnsnooze={() => unsnoozeAlert(selectedAlert.id!)}
                  onSuppressProcess={() => {
                    const processName = selectedAlert.metrics?.memory_forecast_process;
                    if (typeof processName === "string") suppressProcess(processName);
                  }}
                  onUnsuppressProcess={() => {
                    const processName = selectedAlert.metrics?.memory_forecast_process;
                    if (typeof processName === "string") unsuppressProcess(processName);
                  }}
                  controlError={alertControlError}
                />
              )}
            </Section>
          </div>

          {/* RIGHT COLUMN — AI CHAT */}
          <div style={{ position: "sticky", top: "28px", height: "calc(100vh - 56px)" }}>
            <AIChat />
          </div>
        </div>
      </div>
      </div>
    </>
  );
}

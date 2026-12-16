import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Database,
  HardDrive,
  LayoutDashboard,
  LogIn,
  Network,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fetchDemoOverview, type DemoOverview } from "../services/api";

interface DemoDashboardProps {
  onSignIn: () => void | Promise<void>;
}

const T = {
  bg: "#050916",
  panel: "#091127",
  panel2: "#0b1530",
  border: "rgba(0, 212, 255, 0.14)",
  accent: "#00d4ff",
  success: "#00ff9d",
  warning: "#ffaa00",
  danger: "#ff3366",
  text: "#e5f3ff",
  muted: "#90a8bd",
  dim: "#5e7388",
};

const styles = `
  @keyframes demoPulse {
    0%, 100% { transform: scale(.96); opacity: .72; }
    50% { transform: scale(1.04); opacity: 1; }
  }
  @keyframes demoOrbit {
    from { transform: rotate(0deg) translateX(59px) rotate(0deg); }
    to { transform: rotate(360deg) translateX(59px) rotate(-360deg); }
  }
  @keyframes demoSweep {
    0% { transform: translateY(-100%); opacity: 0; }
    20% { opacity: .7; }
    100% { transform: translateY(260px); opacity: 0; }
  }
  @keyframes demoReveal {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .demo-shell {
    width: 100%;
    min-width: 0;
    min-height: 100vh;
    display: grid;
    grid-template-columns: 224px minmax(0, 1fr);
    background:
      linear-gradient(rgba(0,212,255,.025) 1px, transparent 1px),
      linear-gradient(90deg, rgba(0,212,255,.025) 1px, transparent 1px),
      radial-gradient(circle at 72% 10%, rgba(0,212,255,.07), transparent 28%),
      ${T.bg};
    background-size: 44px 44px, 44px 44px, auto, auto;
    color: ${T.text};
  }
  .demo-sidebar {
    height: 100vh;
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    border-right: 1px solid ${T.border};
    background: rgba(5, 10, 25, .96);
    padding: 18px 14px;
  }
  .demo-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 42px;
    padding: 0 8px;
  }
  .demo-brand-mark {
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 1px solid rgba(0,212,255,.55);
    color: ${T.accent};
    background: rgba(0,212,255,.07);
  }
  .demo-nav { display: grid; gap: 4px; margin-top: 22px; }
  .demo-nav button {
    height: 42px;
    border: 0;
    border-left: 2px solid transparent;
    background: transparent;
    color: ${T.muted};
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 0 12px;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  .demo-nav button.active {
    color: ${T.text};
    border-left-color: ${T.accent};
    background: linear-gradient(90deg, rgba(0,212,255,.12), transparent);
  }
  .demo-nav button:hover { color: ${T.text}; background: rgba(0,212,255,.06); }
  .demo-sidebar-foot { margin-top: auto; }
  .demo-signin {
    width: 100%;
    min-height: 44px;
    border: 1px solid rgba(0,212,255,.42);
    background: rgba(0,212,255,.08);
    color: ${T.accent};
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font: 700 11px "Courier New", monospace;
    letter-spacing: .06em;
    cursor: pointer;
  }
  .demo-signin:hover { background: rgba(0,212,255,.14); border-color: ${T.accent}; }
  .demo-main { min-width: 0; padding: 22px 28px 24px; }
  .demo-header {
    min-height: 58px;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 18px;
    border-bottom: 1px solid ${T.border};
  }
  .demo-eyebrow, .demo-label {
    font: 700 10px "Courier New", monospace;
    letter-spacing: .12em;
    text-transform: uppercase;
  }
  .demo-eyebrow { color: ${T.accent}; }
  .demo-title { margin: 5px 0 0; font-size: clamp(20px, 2vw, 28px); letter-spacing: -.02em; }
  .demo-header-actions { display:flex; align-items:center; gap:8px; }
  .demo-icon-button {
    width: 36px; height: 36px; display:grid; place-items:center;
    border:1px solid ${T.border}; background:rgba(9,17,39,.8); color:${T.muted}; cursor:pointer;
  }
  .demo-icon-button:hover { color:${T.accent}; border-color:rgba(0,212,255,.45); }
  .synthetic-banner {
    margin: 14px 0 12px;
    min-height: 38px;
    display:flex; align-items:center; justify-content:space-between; gap:12px;
    border: 1px solid rgba(255,170,0,.32);
    background: linear-gradient(90deg, rgba(255,170,0,.10), rgba(255,170,0,.025));
    padding: 8px 12px;
  }
  .synthetic-banner strong { color:${T.warning}; font: 700 11px "Courier New", monospace; letter-spacing:.07em; }
  .synthetic-banner span { color:${T.muted}; font-size:11px; }
  .demo-grid {
    display:grid;
    grid-template-columns: repeat(4, minmax(0,1fr));
    gap:10px;
    animation: demoReveal .45s ease both;
  }
  .demo-grid > *, .demo-content-grid > *, .lower-grid > * { min-width:0; }
  .metric-card {
    min-height: 112px;
    border:1px solid ${T.border};
    background:linear-gradient(145deg, rgba(12,25,57,.92), rgba(7,14,31,.92));
    padding:14px 14px 12px;
    position:relative;
    overflow:hidden;
  }
  .metric-card::after {
    content:""; position:absolute; right:-20px; bottom:-38px; width:90px; height:90px;
    border:1px solid rgba(0,212,255,.08); transform:rotate(45deg);
  }
  .metric-head { display:flex; justify-content:space-between; align-items:center; color:${T.muted}; }
  .metric-value { margin-top:12px; font:700 30px "Courier New", monospace; letter-spacing:-.04em; }
  .metric-foot { margin-top:7px; display:flex; justify-content:space-between; color:${T.dim}; font-size:10px; }
  .demo-content-grid {
    display:grid;
    grid-template-columns:minmax(0, 1.78fr) 290px;
    gap:10px;
    margin-top:10px;
  }
  .panel {
    min-width:0;
    border:1px solid ${T.border};
    background:rgba(8,16,36,.88);
  }
  .panel-head {
    height:48px; display:flex; align-items:center; justify-content:space-between;
    border-bottom:1px solid ${T.border}; padding:0 14px;
  }
  .panel-title { display:flex; align-items:center; gap:8px; font-size:13px; font-weight:700; }
  .chart-panel { min-width:0; }
  .chart-wrap { height:260px; padding:10px 10px 4px 2px; position:relative; overflow:hidden; }
  .chart-wrap::after {
    content:""; position:absolute; left:0; right:0; height:1px;
    background:linear-gradient(90deg, transparent, rgba(0,212,255,.55), transparent);
    animation: demoSweep 6s linear infinite;
  }
  .orb-panel {
    min-height:310px;
    display:flex;
    flex-direction:column;
  }
  .orb-stage {
    flex:1; min-height:260px; display:grid; place-items:center; position:relative;
  }
  .orb-stage::before, .orb-stage::after {
    content:""; position:absolute; border:1px solid rgba(0,212,255,.12); border-radius:50%;
  }
  .orb-stage::before { width:178px; height:178px; }
  .orb-stage::after { width:132px; height:132px; border-style:dashed; }
  .orb-core {
    width:108px; height:108px; border-radius:50%;
    display:grid; place-items:center; position:relative; z-index:2;
    border:1px solid rgba(0,212,255,.8);
    background:radial-gradient(circle at 38% 32%, #baf4ff 0, #00a8d8 11%, #075c92 38%, #071326 68%);
    box-shadow:0 0 28px rgba(0,212,255,.32), inset 0 0 26px rgba(0,212,255,.25);
    animation:demoPulse 3.2s ease-in-out infinite;
  }
  .orb-core-inner { text-align:center; }
  .orb-core-inner strong { display:block; font:700 24px "Courier New", monospace; }
  .orb-core-inner span { color:${T.accent}; font:700 9px "Courier New", monospace; }
  .orbit-dot {
    position:absolute; z-index:3; left:calc(50% - 3px); top:calc(50% - 3px);
    width:6px; height:6px; border-radius:50%; background:${T.success};
    box-shadow:0 0 10px ${T.success}; animation:demoOrbit 5.5s linear infinite;
  }
  .lower-grid {
    display:grid;
    grid-template-columns:minmax(0,1.15fr) minmax(270px,.85fr);
    gap:10px;
    margin-top:10px;
    min-width:0;
  }
  .table-wrap { min-width:0; max-width:100%; overflow-x:auto; }
  .demo-shell table { width:100%; border-collapse:collapse; min-width:620px; }
  th {
    height:38px; text-align:left; color:${T.dim}; font:700 9px "Courier New", monospace;
    text-transform:uppercase; letter-spacing:.08em; border-bottom:1px solid ${T.border}; padding:0 12px;
  }
  td {
    height:50px; border-bottom:1px solid rgba(0,212,255,.07); padding:0 12px;
    color:${T.muted}; font-size:12px;
  }
  tbody tr:hover { background:rgba(0,212,255,.035); }
  .status-pill {
    display:inline-flex; align-items:center; gap:6px; color:${T.success};
    font:700 9px "Courier New", monospace; text-transform:uppercase;
  }
  .status-pill::before { content:""; width:5px; height:5px; border-radius:50%; background:currentColor; box-shadow:0 0 7px currentColor; }
  .feed { padding:5px 14px 8px; }
  .feed-row { display:grid; grid-template-columns:18px minmax(0,1fr) auto; gap:8px; align-items:start; padding:10px 0; border-bottom:1px solid rgba(0,212,255,.07); }
  .feed-row:last-child { border-bottom:0; }
  .feed-copy { color:${T.text}; font-size:12px; line-height:1.35; }
  .feed-time { color:${T.dim}; font:9px "Courier New", monospace; white-space:nowrap; }
  .health-row { display:grid; grid-template-columns:minmax(92px,max-content) minmax(0,1fr) 44px; align-items:center; gap:8px; padding:8px 14px; }
  .health-label { color:${T.muted}; font-size:11px; }
  .health-track { height:5px; background:rgba(255,255,255,.06); overflow:hidden; }
  .health-fill { height:100%; background:${T.success}; box-shadow:0 0 8px rgba(0,255,157,.35); }
  .health-value { text-align:right; color:${T.text}; font:700 10px "Courier New", monospace; }
  .alert-list { padding:8px 12px; }
  .alert-row {
    display:grid; grid-template-columns:22px minmax(0,1fr) auto; gap:8px; align-items:start;
    padding:9px 0; border-bottom:1px solid rgba(0,212,255,.07);
  }
  .alert-row:last-child { border-bottom:0; }
  .alert-text { color:${T.text}; font-size:11px; line-height:1.35; }
  .demo-loading, .demo-error {
    min-height:420px; display:grid; place-items:center; text-align:center;
  }
  .loading-ring { width:56px;height:56px;border-radius:50%;border:1px solid ${T.border};border-top-color:${T.accent};animation:demoOrbit 1.2s linear infinite; }
  .demo-mobile-menu { display:none; }
  @media (max-width: 1100px) {
    .demo-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
    .demo-content-grid { grid-template-columns:minmax(0,1fr) 260px; }
  }
  @media (max-width: 820px) {
    .demo-shell { grid-template-columns:1fr; }
    .demo-sidebar { position:fixed; width:224px; transform:translateX(-100%); transition:transform .2s ease; }
    .demo-sidebar.open { transform:translateX(0); box-shadow:20px 0 60px rgba(0,0,0,.55); }
    .demo-mobile-menu { display:grid; }
    .demo-main { padding:14px; }
    .demo-header { padding-top:2px; }
    .demo-content-grid, .lower-grid { grid-template-columns:minmax(0,1fr); }
    .orb-panel { min-height:280px; }
  }
  @media (max-width: 560px) {
    .demo-grid { grid-template-columns:1fr 1fr; }
    .metric-card { min-height:100px; }
    .metric-value { font-size:24px; }
    .chart-wrap { height:216px; }
    .synthetic-banner { align-items:flex-start; }
    .synthetic-banner span { display:none; }
    .demo-header-actions .demo-icon-button:not(.demo-mobile-menu) { display:none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .demo-shell * { animation-duration:.01ms !important; animation-iteration-count:1 !important; }
  }
`;

function formatMetric(value: number, suffix = "%") {
  return `${value.toFixed(1)}${suffix}`;
}

function formatBytesPerSecond(value: number) {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(value / 1024).toFixed(1)} KB/s`;
}

export default function DemoDashboard({ onSignIn }: DemoDashboardProps) {
  const [data, setData] = useState<DemoOverview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetchDemoOverview()
      .then((overview) => {
        if (active) setData(overview);
      })
      .catch((caught: unknown) => {
        console.error("Demo dashboard data could not be loaded:", caught);
        if (active) setError("Demo data could not be loaded. Please try again.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const retry = () => {
    setLoading(true);
    setError("");
    fetchDemoOverview()
      .then(setData)
      .catch((caught: unknown) => {
        console.error("Demo dashboard data could not be loaded:", caught);
        setError("Demo data could not be loaded. Please try again.");
      })
      .finally(() => setLoading(false));
  };

  const navItems = [
    [LayoutDashboard, "Overview", true],
    [Activity, "Telemetry", false],
    [Server, "Processes", false],
    [ShieldCheck, "Security", false],
    [Bell, "Alerts", false],
  ] as const;

  const processes = data ? [
    { name: "system-monitor", pid: "1842", cpu: data.metrics.cpu_percent * 0.18, memory: data.metrics.memory * 0.31, state: "Running" },
    { name: "data-ingestor", pid: "2098", cpu: data.metrics.cpu_percent * 0.27, memory: data.metrics.memory * 0.24, state: "Running" },
    { name: "telemetry-agent", pid: "2311", cpu: data.metrics.cpu_percent * 0.12, memory: data.metrics.memory * 0.17, state: "Running" },
    { name: "index-worker", pid: "2674", cpu: data.metrics.cpu_percent * 0.09, memory: data.metrics.memory * 0.13, state: "Idle" },
  ] : [];

  const alertColor = (severity: string) =>
    severity.toLowerCase() === "critical" ? T.danger : severity.toLowerCase() === "warning" ? T.warning : T.accent;

  return (
    <div className="demo-shell">
      <style>{styles}</style>
      {sidebarOpen && (
        <button
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 19, border: 0, background: "rgba(0,0,0,.55)" }}
        />
      )}
      <aside className={`demo-sidebar ${sidebarOpen ? "open" : ""}`} aria-label="Demo navigation">
        <div className="demo-brand">
          <div className="demo-brand-mark"><ShieldCheck size={15} /></div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: ".04em" }}>CVIS</div>
            <div style={{ color: T.accent, font: "700 8px 'Courier New', monospace", letterSpacing: ".16em" }}>GUEST CONSOLE</div>
          </div>
        </div>
        <nav className="demo-nav" aria-label="Primary">
          {navItems.map(([Icon, label, active]) => (
            <button key={label} type="button" className={active ? "active" : ""} onClick={() => setSidebarOpen(false)}>
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="demo-sidebar-foot">
          <button type="button" className="demo-signin" onClick={() => void onSignIn()}>
            <LogIn size={15} /> SIGN IN FOR YOUR DATA
          </button>
        </div>
      </aside>

      <main className="demo-main">
        <header className="demo-header">
          <div>
            <div className="demo-eyebrow">SYSTEM / OVERVIEW</div>
            <h1 className="demo-title">Operations Console</h1>
          </div>
          <div className="demo-header-actions">
            <button type="button" className="demo-icon-button demo-mobile-menu" aria-label="Open navigation" onClick={() => setSidebarOpen(true)}>
              <ChevronRight size={17} />
            </button>
            <button type="button" className="demo-icon-button" aria-label="Search" title="Search"><Search size={16} /></button>
            <button type="button" className="demo-icon-button" aria-label="Settings" title="Settings"><Settings size={16} /></button>
            <button type="button" className="demo-icon-button" aria-label="Notifications" title="Notifications"><Bell size={16} /></button>
          </div>
        </header>

        <div className="synthetic-banner" role="status">
          <strong>SYNTHETIC DATA ONLY</strong>
          <span>{data ? `${data.label} · ${data.device_name}` : "Guest demonstration · no live telemetry"}</span>
        </div>

        {loading && (
          <div className="demo-loading" role="status" aria-live="polite">
            <div>
              <div className="loading-ring" style={{ margin: "0 auto 14px" }} />
              <div className="demo-label" style={{ color: T.accent }}>Initializing synthetic overview</div>
            </div>
          </div>
        )}

        {error && (
          <div className="demo-error" role="alert">
            <div>
              <AlertTriangle size={28} color={T.danger} style={{ marginBottom: 8 }} />
              <p style={{ color: "#ff9aaa" }}>{error}</p>
              <button type="button" className="demo-signin" style={{ width: 140, margin: "12px auto 0" }} onClick={retry}>
                <RefreshCw size={14} /> RETRY
              </button>
            </div>
          </div>
        )}

        {data && !loading && (
          <>
            <section className="demo-grid" aria-label="System metrics">
              {[
                { label: "CPU LOAD", value: formatMetric(data.metrics.cpu_percent), foot: "12 cores", icon: Cpu, color: T.accent },
                { label: "MEMORY", value: formatMetric(data.metrics.memory), foot: "used / 32 GB", icon: Database, color: T.success },
                { label: "DISK", value: formatMetric(data.metrics.disk_percent), foot: "NVMe array", icon: HardDrive, color: T.warning },
                { label: "NETWORK TX", value: formatBytesPerSecond(data.metrics.network_sent_bytes_per_sec), foot: "2.4 Gbps link", icon: Wifi, color: T.accent },
              ].map(({ label, value, foot, icon: Icon, color }) => (
                <article className="metric-card" key={label}>
                  <div className="metric-head"><span className="demo-label">{label}</span><Icon size={16} color={color} /></div>
                  <div className="metric-value">{value}</div>
                  <div className="metric-foot"><span>{foot}</span><span style={{ color }}>SYNTH</span></div>
                </article>
              ))}
            </section>

            <section className="demo-content-grid">
              <article className="panel chart-panel" aria-label="CPU and memory history">
                <div className="panel-head">
                  <div className="panel-title"><Activity size={15} color={T.accent} /> Resource timeline</div>
                  <span className="demo-label" style={{ color: T.dim }}>LAST 60 MIN</span>
                </div>
                <div className="chart-wrap">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.history} margin={{ top: 8, right: 8, left: -22, bottom: 0 }}>
                      <defs>
                        <linearGradient id="cpuFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={T.accent} stopOpacity={0.28} />
                          <stop offset="100%" stopColor={T.accent} stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="memFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={T.success} stopOpacity={0.16} />
                          <stop offset="100%" stopColor={T.success} stopOpacity={0.01} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="rgba(0,212,255,.08)" vertical={false} />
                      <XAxis dataKey="time" axisLine={false} tickLine={false} tick={{ fill: T.dim, fontSize: 9, fontFamily: "Courier New" }} />
                      <YAxis domain={[0, 100]} axisLine={false} tickLine={false} tick={{ fill: T.dim, fontSize: 9, fontFamily: "Courier New" }} />
                      <Tooltip
                        contentStyle={{ background: "#071027", border: `1px solid ${T.border}`, borderRadius: 0, fontSize: 11 }}
                        labelStyle={{ color: T.muted, fontFamily: "Courier New" }}
                      />
                      <Area type="monotone" dataKey="cpu" name="CPU" stroke={T.accent} strokeWidth={2} fill="url(#cpuFill)" />
                      <Area type="monotone" dataKey="memory" name="Memory" stroke={T.success} strokeWidth={1.5} fill="url(#memFill)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </article>

              <article className="panel orb-panel" aria-label="System health pulse">
                <div className="panel-head">
                  <div className="panel-title"><Network size={15} color={T.success} /> System pulse</div>
                  <span className="status-pill">Nominal</span>
                </div>
                <div className="orb-stage">
                  <div className="orbit-dot" />
                  <div className="orb-core">
                    <div className="orb-core-inner">
                      <strong>{data.status === "healthy" ? "100" : "94"}</strong>
                      <span>HEALTH</span>
                    </div>
                  </div>
                </div>
              </article>
            </section>

            <section className="lower-grid">
              <article className="panel" aria-label="Synthetic process table">
                <div className="panel-head">
                  <div className="panel-title"><Cpu size={15} color={T.accent} /> Active processes</div>
                  <span className="demo-label" style={{ color: T.warning }}>Derived · synthetic</span>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>Process</th><th>PID</th><th>CPU</th><th>Memory</th><th>State</th></tr>
                    </thead>
                    <tbody>
                      {processes.map((process) => (
                        <tr key={process.pid}>
                          <td style={{ color: T.text, fontFamily: "Courier New, monospace" }}>{process.name}</td>
                          <td>{process.pid}</td>
                          <td>{process.cpu.toFixed(1)}%</td>
                          <td>{process.memory.toFixed(1)}%</td>
                          <td><span className="status-pill" style={{ color: process.state === "Idle" ? T.warning : T.success }}>{process.state}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </article>

              <div style={{ display: "grid", gap: 10 }}>
                <article className="panel" aria-label="Health summary">
                  <div className="panel-head">
                    <div className="panel-title"><CheckCircle2 size={15} color={T.success} /> Health summary</div>
                    <span className="demo-label" style={{ color: T.success }}>4 / 4</span>
                  </div>
                  {[
                    ["Compute", data.metrics.cpu_percent, T.accent],
                    ["Memory", data.metrics.memory, T.success],
                    ["Storage", data.metrics.disk_percent, T.warning],
                    ["Network · Synthetic", Math.min(100, (data.metrics.network_recv_bytes_per_sec / 1024 / 1024) * 18 + 68), T.accent],
                  ].map(([label, value, color]) => (
                    <div className="health-row" key={String(label)}>
                      <span className="health-label">{String(label)}</span>
                      <div className="health-track"><div className="health-fill" style={{ width: `${Math.min(100, Number(value))}%`, background: String(color) }} /></div>
                      <span className="health-value">{Number(value).toFixed(0)}%</span>
                    </div>
                  ))}
                </article>

                <article className="panel" aria-label="Activity feed and alerts">
                  <div className="panel-head">
                    <div className="panel-title"><Bell size={15} color={T.warning} /> Activity & alerts</div>
                    <span className="demo-label" style={{ color: T.dim }}>{data.alerts.length} ITEMS</span>
                  </div>
                  <div className="alert-list">
                    {data.alerts.map((alert, index) => (
                      <div className="alert-row" key={`${alert.message}-${index}`}>
                        <AlertTriangle size={14} color={alertColor(alert.severity)} />
                        <span className="alert-text">{alert.message}</span>
                        <span className="feed-time">SYNTH</span>
                      </div>
                    ))}
                    <div className="feed-row">
                      <CheckCircle2 size={14} color={T.success} />
                      <span className="feed-copy">Synthetic snapshot refreshed</span>
                      <span className="feed-time">NOW</span>
                    </div>
                  </div>
                </article>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

import { useEffect, useState } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import type { NetHost, NetState, OverlayApi, TelemetrySnapshot } from "../api";

const GB = 1024 ** 3;
const gb = (b: number | null | undefined) => (b == null ? "—" : `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB`);
const ROLES = ["gateway", "lan", "internet", "other"] as const;

/** Last pings as a small line; gaps (no answer) drop to the bottom in red. */
function Spark({ values }: { values: (number | null)[] }) {
  if (values.length < 2) return <svg className="dash-spark" viewBox="0 0 100 24" aria-hidden="true" />;
  const max = Math.max(5, ...values.map((v) => v ?? 0));
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${v == null ? 24 : 22 - (v / max) * 20}`).join(" ");
  return (
    <svg className="dash-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} />
      {values.map((v, i) => (v == null ? <circle key={i} cx={(i / (values.length - 1)) * 100} cy={22} r={1.8} className="is-miss" /> : null))}
    </svg>
  );
}

function Stat({ label, value, sub, pct }: { label: string; value: string; sub?: string; pct?: number | null }) {
  return (
    <div className="dash-stat">
      <span>{label}</span><strong>{value}</strong>{sub && <small>{sub}</small>}
      {pct != null && <i className={pct >= 90 ? "is-hot" : pct >= 70 ? "is-warm" : ""} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />}
    </div>
  );
}

/** PC load (CPU, RAM, disk, GPU) and the network: latency to each listed host, with the uplink check. */
export function SystemView({ api, telemetry }: { api: Pick<OverlayApi, "netsysGet" | "netsysSetHosts" | "on">; telemetry: TelemetrySnapshot | null }) {
  const [net, setNet] = useState<NetState | null>(null);
  const [hosts, setHosts] = useState<NetHost[]>([]);
  const [edit, setEdit] = useState<NetHost[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void api.netsysGet?.().then((r) => { if (r) { setNet(r.state); setHosts(r.hosts); } }).catch(() => {});
    return typeof api.on === "function" ? api.on("netsys:update", (s) => setNet(s)) : undefined;
  }, [api]);
  const sys = telemetry?.system;
  const cpu = sys?.cpu.value ?? null;
  const mem = sys?.memory;
  const memPct = mem?.usedBytes != null && mem.totalBytes ? (mem.usedBytes / mem.totalBytes) * 100 : null;
  const disk = sys?.disk;
  const gpuPct = telemetry?.gpu?.utilization.value ?? null;
  const vramUsed = telemetry?.gpu?.dedicatedUsed.value ?? null;
  const vramTotal = telemetry?.gpu?.dedicatedTotal.value ?? null;
  const diskUsedPct = disk?.freeBytes != null && disk.totalBytes ? 100 - (disk.freeBytes / disk.totalBytes) * 100 : null;
  const save = () => {
    if (!edit) return;
    void api.netsysSetHosts?.(edit.filter((h) => h.host.trim())).then((r) => {
      if (r && "error" in r && r.error) { setErr(r.error); return; }
      if (r && "hosts" in r && r.hosts) { setHosts(r.hosts); setEdit(null); setErr(null); }
    });
  };
  return (
    <section className="dash-panel dash-system" aria-label="System">
      <header className="dash-panel-head"><div><span className="dash-eyebrow">This PC and the network</span><h2>System</h2></div></header>
      <div className="dash-stats">
        <Stat label="CPU" value={cpu == null ? "—" : `${Math.round(cpu)}%`} pct={cpu} />
        <Stat label="Memory" value={gb(mem?.usedBytes)} sub={`of ${gb(mem?.totalBytes)}`} pct={memPct} />
        <Stat label={`Disk ${disk?.drive ?? ""}`} value={`${gb(disk?.freeBytes)} free`} sub={`of ${gb(disk?.totalBytes)}`} pct={diskUsedPct} />
        <Stat label="GPU" value={gpuPct == null ? "—" : `${Math.round(gpuPct)}%`} sub={vramUsed != null ? `${gb(vramUsed)}${vramTotal ? ` of ${gb(vramTotal)}` : ""} VRAM` : telemetry?.gpu?.reason ?? "no reading yet"} pct={gpuPct} />
      </div>
      {net?.uplinkDown && <p className="dash-net-alert" role="alert"><AlertTriangle size={15} /> The uplink looks down: {net.uplinkDown}.</p>}
      <div className="dash-summary-sec">
        <h3>Network {net ? <small>checked {new Date(net.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small> : null}</h3>
        {!edit ? (
          <>
            <table className="dash-net">
              <thead><tr><th /><th>Host</th><th>Role</th><th>Latency</th><th>Last 20 checks</th></tr></thead>
              <tbody>
                {!(net?.hosts ?? hosts).length && (
                  <tr><td /><td colSpan={4} className="dash-muted">No hosts yet. Press Edit hosts and add your router as gateway and a machine on your network as lan.</td></tr>
                )}
                {(net?.hosts ?? hosts.map((h) => ({ ...h, ms: null, history: [] }))).map((h) => (
                  <tr key={h.host}>
                    <td><span className={`dash-net-dot ${h.ms == null ? (h.history.length ? "is-down" : "") : h.ms > 100 ? "is-slow" : "is-ok"}`} /></td>
                    <td><strong>{h.name}</strong><small>{h.host}</small></td>
                    <td>{h.role}</td>
                    <td>{h.ms == null ? (h.history.length ? "no answer" : "…") : `${h.ms} ms`}</td>
                    <td><Spark values={h.history} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" className="dash-run-btn" onClick={() => setEdit(hosts.filter((h) => h.name !== "Home Assistant").map((h) => ({ ...h })))}>Edit hosts</button>
            <p className="dash-muted">Mark your router as gateway and a machine on your own network as lan: Cortex warns when the gateway is slow while the LAN is fast (a broken uplink). Home Assistant is added from Settings.</p>
          </>
        ) : (
          <div className="dash-net-edit">
            {edit.map((h, i) => (
              <div key={i} className="dash-net-row">
                <input value={h.name} placeholder="Name" aria-label="Name" onChange={(e) => setEdit(edit.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input value={h.host} placeholder="192.168.50.1 or host.name" aria-label="Host" spellCheck={false} onChange={(e) => setEdit(edit.map((x, j) => (j === i ? { ...x, host: e.target.value } : x)))} />
                <select value={h.role} aria-label="Role" onChange={(e) => setEdit(edit.map((x, j) => (j === i ? { ...x, role: e.target.value as NetHost["role"] } : x)))}>
                  {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button type="button" aria-label="Remove host" onClick={() => setEdit(edit.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
              </div>
            ))}
            <div className="dash-net-actions">
              <button type="button" className="dash-run-btn" disabled={edit.length >= 16} onClick={() => setEdit([...edit, { name: "", host: "", role: "lan" }])}><Plus size={14} /> Add host</button>
              <button type="button" className="dash-run-btn is-primary" onClick={save}>Save</button>
              <button type="button" className="dash-run-btn" onClick={() => { setEdit(null); setErr(null); }}>Cancel</button>
              {err && <span className="dash-net-err">{err}</span>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

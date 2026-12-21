import type { gauges } from "./model";

export function GaugeRing({ g }: { g: ReturnType<typeof gauges>[number] }) {
  const R = 18.5;
  const C = 2 * Math.PI * R;
  // Shown as percent used, the way Claude Code and Copilot report it.
  const known = g.pctLeft !== null;
  const used = known ? Math.round(100 - g.pctLeft!) : null;
  const valueText = known ? `${used} percent used${g.age ? `, saved ${g.age}` : ""}${g.stale ? ", stale" : ""}` : "no data";
  return (
    <div className={`dash-gauge${known ? ` lvl-${g.level}` : " is-empty"}${g.stale ? " is-stale" : ""}`} role="meter" aria-label={`${g.label} quota`}
      aria-valuemin={0} aria-valuemax={100} {...(known ? { "aria-valuenow": used! } : {})} aria-valuetext={valueText}
      title={g.id === "claude-week" ? `Opus + Sonnet share this limit. ${g.hint}` : g.hint}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle className="dash-gauge-track" cx="22" cy="22" r={R} />
        {known && <circle className="dash-gauge-fill" cx="22" cy="22" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - used! / 100)} transform="rotate(-90 22 22)" />}
        <text x="22" y="23" textAnchor="middle" dominantBaseline="middle">{known ? `${used}%` : "—"}</text>
      </svg>
      <span className="dash-gauge-label">{g.label}</span>
      <span className="dash-gauge-sub">{g.sub}</span>
    </div>
  );
}

export function StatusPill({ value, tone, title }: { value: string; tone?: string; title?: string }) {
  return <span className={`dash-status-pill ${tone ?? value.toLowerCase()}`} title={title || value}>{value}</span>;
}

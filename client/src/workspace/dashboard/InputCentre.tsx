import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { NEVER_AUTO_TAGS, type Decision, type DecisionRule, type TaskView } from "../api";

const ago = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

type AnswerFn = (id: string, optionId: string, note: string, always?: boolean) => Promise<string | null>;

function DecisionCard({ d, now, onAnswer }: { d: Decision; now: number; onAnswer: AnswerFn }) {
  const [note, setNote] = useState("");
  const [always, setAlways] = useState(false);
  const canRule = !!d.tag && d.kind !== "blocker" && !NEVER_AUTO_TAGS.includes(d.tag);
  const [noteOpen, setNoteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (optionId: string) => {
    setBusy(true); setError(null);
    const err = await (always ? onAnswer(d.id, optionId, note.trim(), true) : onAnswer(d.id, optionId, note.trim()));
    setBusy(false);
    if (err) setError(err);
  };
  return (
    <li className={`dash-input-card${d.blocking ? " is-blocking" : ""}${now - d.createdAt > 3_600_000 ? " is-aging" : ""}`} aria-label={`Decision ${d.id}`}>
      <div className="dash-input-card-head">
        <span className="dash-input-num">{d.id}</span>
        {d.kind === "blocker" && <span className="dash-input-tag">Needs you</span>}
        {d.blocking && <span className="dash-input-tag is-blocking">Run paused</span>}
        <span className="dash-input-age" title="How long Cortex has waited">waiting {ago(now - d.createdAt).replace(/ ago$/, "")}</span>
      </div>
      <strong className="dash-input-q">{d.question}</strong>
      {d.context && <p className="dash-input-ctx">{d.context}</p>}
      <div className="dash-input-options">
        {d.options.map((o) => (
          <button key={o.id} type="button" disabled={busy}
            className={`dash-input-opt${d.recommended === o.id ? " is-recommended" : ""}`}
            title={o.detail || o.label} onClick={() => void pick(o.id)}>
            <span>{o.label}</span>
            {d.recommended === o.id && <em>Recommended</em>}
            {o.detail && <small>{o.detail}</small>}
          </button>
        ))}
      </div>
      {noteOpen
        ? <input className="dash-input-note" aria-label={`Note for ${d.id}`} maxLength={600} placeholder="Optional note for Cortex, sent with your choice" value={note} onChange={(e) => setNote(e.target.value)} />
        : <button type="button" className="dash-input-link" onClick={() => setNoteOpen(true)}>Add a note</button>}
      {canRule && (
        <label className="dash-input-always" title={`Future "${d.tag}" questions take the option you pick now, without asking. Remove the rule any time below.`}>
          <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} /> Always allow this ({d.tag})
        </label>
      )}
      {error && <p className="dash-input-error" role="alert">{error}</p>}
    </li>
  );
}

/** A plan.md step that waits on the user: answer it in a line, or have Cortex turn it into a decision card. */
type PlanReplyFn = (step: string, reply?: string, mode?: "decide" | "decide-all") => Promise<string | null>;

function PlanStepRow({ step, onReply }: { step: string; onReply: PlanReplyFn }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const send = async (reply?: string, mode?: "decide") => {
    setBusy(true); setNote(null);
    const err = await (mode ? onReply(step, reply, mode) : onReply(step, reply));
    setBusy(false);
    setNote(err ?? (mode ? "Cortex will decide and tell you what it chose" : reply ? "Sent to Cortex" : "Asked Cortex for a decision card"));
    if (!err) { setOpen(false); setText(""); }
  };
  return (
    <li className="dash-input-plan-row">
      <span>{step}</span>
      <div className="dash-input-options">
        <button type="button" className="dash-input-opt is-recommended" disabled={busy} onClick={() => setOpen((v) => !v)}><span>Answer</span></button>
        <button type="button" className="dash-input-opt" disabled={busy} title="Cortex picks what it recommends from the whole project, acts, and tells you why. Pushes, deletes and spending still come back to you." onClick={() => void send(undefined, "decide")}><span>Cortex decides</span></button>
        <button type="button" className="dash-input-opt" disabled={busy} title="Cortex writes it up as a plain-language card with options" onClick={() => void send()}><span>Make it a card</span></button>
      </div>
      {open && (
        <form className="dash-input-plan-form" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send(text.trim()); }}>
          <input className="dash-input-note" aria-label={`Answer for: ${step}`} maxLength={600} placeholder="Your answer, sent to Cortex" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <button type="submit" className="dash-input-opt is-recommended" disabled={busy || !text.trim()}><span>Send</span></button>
        </form>
      )}
      {note && <p className="dash-input-ctx" role="status">{note}</p>}
    </li>
  );
}

function DecideAll({ onReply }: { onReply: PlanReplyFn }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="dash-input-options">
      <button type="button" className="dash-input-opt is-recommended" disabled={busy}
        title="Cortex settles each step itself and tells you what it chose. Pushes, deletes, spending and things only you can do still come back as cards."
        onClick={async () => { setBusy(true); const err = await onReply("", undefined, "decide-all"); setBusy(false); setNote(err ?? "Cortex will settle these and report back"); }}>
        <span>Let Cortex decide all of these</span>
      </button>
      {note && <p className="dash-input-ctx" role="status">{note}</p>}
    </div>
  );
}

function ReviewCard({ task, now, onAccept, onOpen }: { task: TaskView; now: number; onAccept: (t: TaskView) => Promise<string | null>; onOpen: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const critical = task.warnings.filter((w) => w.severity === "critical");
  const accept = async () => {
    setBusy(true); setError(null);
    const err = await onAccept(task);
    setBusy(false);
    if (err) setError(err);
  };
  return (
    <li className="dash-input-card is-review" aria-label={`Review ${task.title}`}>
      <div className="dash-input-card-head">
        <span className="dash-input-num is-review">Review</span>
        {task.warnings.length > 0 && <span className={`dash-input-tag${critical.length ? " is-critical" : ""}`}>{task.warnings.length} warning{task.warnings.length === 1 ? "" : "s"}</span>}
        <span className="dash-input-age">{ago(now - task.updatedAt)}</span>
      </div>
      <strong className="dash-input-q">{task.title}</strong>
      {(task.latestJob?.summary || task.reason) && <p className="dash-input-ctx">{task.latestJob?.summary || task.reason}</p>}
      {critical.length > 0 && <p className="dash-input-ctx is-critical">{critical.map((w) => w.title).join(" · ")}</p>}
      <div className="dash-input-options">
        <button type="button" className="dash-input-opt is-recommended" disabled={busy} onClick={() => void accept()}><span><Check size={13} /> Accept</span></button>
        <button type="button" className="dash-input-opt" onClick={() => onOpen(task.id)}><span>Open task</span></button>
      </div>
      {error && <p className="dash-input-error" role="alert">{error}</p>}
    </li>
  );
}

/**
 * Everything waiting on the user, in one numbered place: Cortex's decisions
 * (one click per option) and finished tasks waiting for review.
 */
export function InputCentre({ decisions, reviews, now, onAnswer, onAccept, onOpenTask, openSignal = 0, recent = [], rules = [], onRemoveRule, planSteps = [], onOpenPlan, onPlanReply }: {
  /** Open plan.md steps addressed to the user. They count as waiting, but are answered in the Cortex pane. */
  planSteps?: string[];
  onOpenPlan?: () => void;
  onPlanReply?: PlanReplyFn;
  decisions: Decision[]; reviews: TaskView[]; now: number;
  onAnswer: AnswerFn;
  rules?: DecisionRule[];
  onRemoveRule?: (tag: string) => void;
  onAccept: (task: TaskView) => Promise<string | null>;
  onOpenTask: (id: string) => void;
  openSignal?: number;
  recent?: Decision[];
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const count = decisions.length + reviews.length + planSteps.length;
  const blocking = decisions.some((d) => d.blocking);
  const oldest = decisions.reduce<Decision | null>((o, d) => (!o || d.createdAt < o.createdAt ? d : o), null);
  const waitedMs = oldest ? now - oldest.createdAt : 0;
  const state = blocking ? "blocking" : count ? (waitedMs > 3_600_000 ? "aging" : "waiting") : "idle";
  const sub = oldest ? `${oldest.id} · waiting ${ago(waitedMs).replace(/ ago$/, "")}` : reviews.length ? `${reviews.length} to review` : planSteps.length ? `${planSteps.length} plan step${planSteps.length === 1 ? "" : "s"} for you` : "Nothing waiting";
  const [showRecent, setShowRecent] = useState(false);
  // The count in the window title shows on the taskbar even when the app is behind other windows.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const base = document.title.replace(/^\(\d+\) /, "");
    document.title = count ? `(${count}) ${base}` : base;
  }, [count]);
  useEffect(() => { if (openSignal > 0) setOpen(true); }, [openSignal]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="dash-attention-wrap" ref={wrap}>
      <button type="button" data-state={state} className={`dash-input-btn${count ? " has-items" : ""}${blocking ? " is-blocking" : ""}`}
        aria-label={`Your input, ${count} waiting`} aria-expanded={open} aria-haspopup="dialog"
        title={count ? `${decisions.length} decision${decisions.length === 1 ? "" : "s"}, ${reviews.length} review${reviews.length === 1 ? "" : "s"}, ${planSteps.length} plan step${planSteps.length === 1 ? "" : "s"} waiting on you` : "Nothing waiting on you"}
        onClick={() => setOpen((v) => !v)}>
        <span className="dash-input-btn-copy"><span>Your input</span><small aria-live="polite">{sub}</small></span><b>{count}</b>
      </button>
      {open && (
        <div className="dash-attention-pop dash-input-pop" role="dialog" aria-label="Your input">
          <header>
            <div>
              <span className="dash-eyebrow">Waiting on you</span>
              <strong>{count ? `${decisions.length} decision${decisions.length === 1 ? "" : "s"} · ${reviews.length} review${reviews.length === 1 ? "" : "s"}${planSteps.length ? ` · ${planSteps.length} plan step${planSteps.length === 1 ? "" : "s"}` : ""}` : "Nothing waiting"}</strong>
            </div>
            <button type="button" className="dash-icon-btn" aria-label="Close your input" onClick={() => setOpen(false)}><X size={14} /></button>
          </header>
          {count === 0 && <p className="dash-attention-empty"><Check size={14} /> Cortex has no open questions and no task is waiting for review.</p>}
          {decisions.length > 0 && <ul>{decisions.map((d) => <DecisionCard key={d.id} d={d} now={now} onAnswer={onAnswer} />)}</ul>}
          {planSteps.length > 0 && (
            <div className="dash-input-plan" aria-label="Plan steps for you">
              <span className="dash-eyebrow">From the plan, waiting on you</span>
              <ul>{planSteps.map((t, i) => (onPlanReply ? <PlanStepRow key={`${i}-${t}`} step={t} onReply={onPlanReply} /> : <li key={`${i}-${t}`}>{t}</li>))}</ul>
              {onPlanReply && planSteps.length > 1 && <DecideAll onReply={onPlanReply} />}
              <p className="dash-input-ctx">Cortex parked these in the plan instead of asking. Answer one, let Cortex decide from what it knows of the project, or have it make a plain-language card.{onOpenPlan && <> <button type="button" className="dash-input-link" onClick={() => { setOpen(false); onOpenPlan(); }}>Open the plan</button></>}</p>
            </div>
          )}
          {reviews.length > 0 && <ul>{reviews.map((t) => <ReviewCard key={t.id} task={t} now={now} onAccept={onAccept} onOpen={(id) => { setOpen(false); onOpenTask(id); }} />)}</ul>}
          {rules.length > 0 && (
            <div className="dash-input-rules" aria-label="Standing rules">
              <span className="dash-eyebrow">Standing rules</span>
              <ul>{rules.map((r) => (
                <li key={r.tag}><code>{r.tag}</code> → {r.option}{onRemoveRule && <button type="button" className="dash-icon-btn" aria-label={`Remove rule ${r.tag}`} onClick={() => onRemoveRule(r.tag)}><X size={12} /></button>}</li>
              ))}</ul>
            </div>
          )}
          {recent.length > 0 && (
            <div className="dash-input-recent">
              <button type="button" className="dash-input-link" aria-expanded={showRecent} onClick={() => setShowRecent((v) => !v)}>{showRecent ? "Hide" : "Show"} {recent.length} recent decision{recent.length === 1 ? "" : "s"}</button>
              {showRecent && <ul>{recent.map((d) => (
                <li key={d.id} className="dash-input-past"><span className="dash-input-num">{d.id}</span> {d.question} <b>{d.state === "answered" ? `→ ${d.answer?.label ?? ""}` : "withdrawn"}</b>{d.answer?.note ? <em> · {d.answer.note}</em> : null}</li>
              ))}</ul>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";

export interface PaneActivity { lastLine: string; lastAt: number }
export type ActivitySnapshot = Record<string, PaneActivity>;
export const PULSE_MS = 3000;
const MAX_LINE = 120;
// CSI, OSC (BEL or ST terminated) and two-char escapes
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CTRL = /[\x00-\x08\x0b-\x1f\x7f]/g;
const EMAIL = /[^\s@]+@[^\s@]+/;

/** Tracks the latest readable output line per pane. Lines that look like email addresses are never kept. */
export function createActivity(now: () => number = Date.now) {
  const state: ActivitySnapshot = {};
  const subs = new Set<() => void>();
  return {
    onData(paneId: string, chunk: string) {
      const lines = chunk.replace(ANSI, "").split(/\r?\n/).map((l) => l.split("\r").pop()!.replace(CTRL, "").trim());
      const line = lines.reverse().find((l) => l && !EMAIL.test(l));
      const prev = state[paneId];
      state[paneId] = { lastLine: line ? line.slice(0, MAX_LINE) : prev?.lastLine ?? "", lastAt: now() };
      subs.forEach((f) => f());
    },
    snapshot: (): ActivitySnapshot => ({ ...state }),
    clear() { for (const k of Object.keys(state)) delete state[k]; subs.forEach((f) => f()); },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  };
}
export type Activity = ReturnType<typeof createActivity>;

/** Snapshot for React: at most one update per `ms`, plus one when the newest pulse expires. */
export function useActivity(activity: Activity, ms = 250): ActivitySnapshot {
  const [snap, setSnap] = useState(() => activity.snapshot());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const expiry = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const flush = () => {
      timer.current = undefined;
      const s = activity.snapshot();
      setSnap(s);
      clearTimeout(expiry.current);
      const newest = Math.max(0, ...Object.values(s).map((a) => a.lastAt));
      const wait = newest + PULSE_MS + 100 - Date.now();
      if (newest && wait > 0) expiry.current = setTimeout(() => setSnap(activity.snapshot()), wait);
    };
    const off = activity.subscribe(() => { timer.current ??= setTimeout(flush, ms); });
    return () => { off(); clearTimeout(timer.current); clearTimeout(expiry.current); timer.current = undefined; };
  }, [activity, ms]);
  return snap;
}

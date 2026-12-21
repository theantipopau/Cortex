import { useEffect, useMemo, useState } from "react";
import { emptyAttentionSnapshot, localAttentionSnapshot, type attentionItems } from "./attention";
import type { AllowedCommandsInfo, AttentionSnapshot, CliStatus, Decision, DecisionRule, DecisionState, OverlayApi } from "../api";

/** The user's name, how the engines are billed, and the decisions waiting on them. `drawer` changing re-reads the keys. */
export function useDecisions(api: OverlayApi, activeId: string | null, drawer: string | null) {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [recentDecisions, setRecentDecisions] = useState<Decision[]>([]);
  const [rules, setRules] = useState<DecisionRule[]>([]);
  const [userName, setUserName] = useState("");
  // Subscription or API billing for the Claude engine (Settings, Providers); re-read when the drawer changes.
  const [billing, setBilling] = useState<"" | "API key" | "gateway">("");
  const [codexBilling, setCodexBilling] = useState(false);
  useEffect(() => { void api.profileGet?.().then((p) => { if (p && !("error" in p)) setUserName(p.userName || ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    void api.cortexKeyStatus?.().then((k) => { setBilling(k && !("error" in k) && k.configured ? (k.baseUrl ? "gateway" : "API key") : ""); }).catch(() => {});
    void api.openaiKeyStatus?.().then((k) => { setCodexBilling(!!(k && !("error" in k) && k.configured)); }).catch(() => {});
  }, [api, drawer]);
  useEffect(() => { void api.decisionRules?.().then((x) => setRules(Array.isArray(x) ? x : [])).catch(() => {}); }, [api, activeId]);
  useEffect(() => {
    const take = (s: DecisionState | null) => { if (s && Array.isArray(s.open)) { setDecisions(s.open); setRecentDecisions(Array.isArray(s.recent) ? s.recent : []); } };
    const off = api.on?.("decisions:update", take);
    void api.decisionsList?.().then(take).catch(() => { /* panel stays empty */ });
    return () => { off?.(); };
  }, [api, activeId]); // decisions live in the project folder: re-read when it changes
  return { userName, billing, codexBilling, decisions, recentDecisions, rules, setRules };
}

/** What is read from the project and the main process on a timer: plan.md, CLI versions, the autopilot run, allowed commands. */
export function useProjectState(api: OverlayApi, activeId: string | null, projectPath: string) {
  const [planText, setPlanText] = useState<string | null>(null);
  const [planLoadedAt, setPlanLoadedAt] = useState<number | null>(null);
  const [cli, setCli] = useState<CliStatus[]>([]);
  const [run, setRun] = useState<{ goal: string; startedAt: number; deadline: number; remainingMs: number } | null>(null);
  const [allowed, setAllowed] = useState<AllowedCommandsInfo | null>(null);

  useEffect(() => {
    if (!projectPath) return;
    let live = true;
    setAllowed(null);
    const read = () => void Promise.resolve(api.allowedGet?.()).then((r) => {
      if (live && r && "entries" in r) setAllowed(r as AllowedCommandsInfo);
    }).catch(() => { /* Settings still reports the file error */ });
    read();
    // 3.1.6: re-read so an edit outside Settings shows in Attention within a minute.
    const timer = window.setInterval(read, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [api, projectPath]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const r = await api.planRead();
        if (!live) return;
        setPlanText(typeof r === "string" ? r : null);
        setPlanLoadedAt(Date.now());
      } catch { /* keep previous plan */ }
    };
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => { live = false; clearInterval(t); };
  }, [api, activeId]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await api.cliStatus(); if (live && Array.isArray(r)) setCli(r); } catch { /* version stays — */ }
    };
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await api.runStatus(); if (live) setRun(r && !("error" in r) ? r : null); } catch { /* no run */ }
    };
    void load();
    const t = setInterval(() => void load(), 5_000);
    return () => { live = false; clearInterval(t); };
  }, [api]);
  return { planText, planLoadedAt, cli, run, setRun, allowed };
}

/** The attention list as the main process keeps it (acknowledged, resolved), or a local one where that is missing. */
export function useAttention(api: OverlayApi, attention: ReturnType<typeof attentionItems>) {
  const [remoteAttention, setRemoteAttention] = useState<AttentionSnapshot>(emptyAttentionSnapshot);
  const attentionKey = useMemo(() => attention.map((item) => `${item.id}|${item.fingerprint}`).join("\n"), [attention]);
  const localAttention = useMemo(() => localAttentionSnapshot(attention), [attention]);
  const attentionSnapshot = typeof api.attentionSync === "function" ? remoteAttention : localAttention;
  const acceptAttention = (next: AttentionSnapshot | null) => {
    if (!next) return;
    setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous));
  };
  useEffect(() => {
    let live = true;
    const accept = (next: AttentionSnapshot | null) => {
      if (!live || !next) return;
      setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous));
    };
    const off = api.on?.("attention:update", accept);
    if (typeof api.attentionGet === "function") {
      void api.attentionGet().then(accept).catch(() => { /* the next sync retries */ });
    }
    return () => { live = false; off?.(); };
  }, [api]);

  useEffect(() => {
    if (typeof api.attentionSync !== "function") return;
    let live = true;
    void api.attentionSync(attention)
      .then((next) => { if (live && next) setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous)); })
      .catch(() => { /* the next lifecycle change retries */ });
    return () => { live = false; };
  }, [api, attentionKey]);

  const acknowledgeAttention = (item: ReturnType<typeof attentionItems>[number]) => {
    if (typeof api.attentionAck !== "function") return;
    void api.attentionAck({ id: item.id, fingerprint: item.fingerprint }).then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  const acknowledgeAllAttention = (items: ReturnType<typeof attentionItems>) => {
    if (typeof api.attentionAckAll !== "function") return;
    void api.attentionAckAll(items.map((item) => ({ id: item.id, fingerprint: item.fingerprint }))).then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  const reactivateAttention = () => {
    if (typeof api.attentionReactivate !== "function") return;
    void api.attentionReactivate().then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  return { attentionSnapshot, acknowledgeAttention, acknowledgeAllAttention, reactivateAttention };
}

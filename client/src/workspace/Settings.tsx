import { EditorsSettings } from "./EditorsSettings";
import { AddAiCard } from "./AddAi";
import { PhoneSettings } from "./PhoneSettings";
import { HaServicesSettings } from "./HaServicesSettings";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { confirmEngine, setupRows, type SetupRow } from "./setupCheck";
import { pickVoice } from "./useVoice";
import { routeVoice } from "./voiceFx";
import type { AllowedCommandsInfo, ApiWorkerStatus, AppInfo, ConnStatus, CortexEngine, VoiceInfo, CortexKeyStatus, CortexTraceInfo, DisplayInfo, ErrorResult, GroqStatus, OverlayApi, UpdateState, WallStatus, WorkerInfo } from "./api";
import { gaugeOptions, readPinnedGauges, writePinnedGauges } from "./dashboard/gauge-prefs";
import "./settings.css";

interface HaRes { ok: boolean; status: number | null; reason: string | null; at: number }
interface Res { status?: string; host?: string | null; url?: string | null; last4?: string | null; lastPush?: HaRes | null; lastSensor?: HaRes | null }
/** "Last push: failed, HTTP 404 at 08:12" so a silent Home Assistant failure has a visible cause. */
const haResult = (label: string, r: HaRes | null | undefined) => {
  if (!r) return null;
  const at = new Date(r.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const why = r.reason ?? (r.status ? `HTTP ${r.status}` : "no answer");
  return `${label}: ${r.ok ? "ok" : `failed, ${why}`} at ${at}`;
};
const isErr = (r: unknown): r is ErrorResult => !!r && typeof r === "object" && "error" in r && typeof r.error === "string" && r.error.length > 0;
const fmt = (r: Res) => (r.status && r.status !== "not-configured" ? `${r.status}${r.host ? ` · ${r.host}` : ""}` : "");
const DEFAULT_LLM = "http://127.0.0.1:8080";
export type SectionId = "setup" | "connections" | "cortex" | "providers" | "editors" | "remote" | "display" | "about";

function SaveButton({ children, ariaLabel, dirty, busy, invalid, hint, type = "button", onClick }: {
  children: ReactNode; ariaLabel: string; dirty: boolean; busy: boolean; invalid?: boolean; hint?: string;
  type?: "button" | "submit"; onClick?: () => void;
}) {
  const title = busy ? "Saving…" : !dirty ? "No changes" : invalid ? hint : undefined;
  return (
    <button type={type} className="settings-btn primary" aria-label={ariaLabel} disabled={busy || !dirty || !!invalid} title={title} onClick={onClick}>
      {children}
    </button>
  );
}

/** Connection settings. The HA token lives only in the input until Save; it is cleared right after the call returns. */
const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

export function SettingsDialog({ api, onClose, displayId = "", onDisplay, wallScale = 1, onWallScale, wallStatus = null, onOpenWall, initialSection }: { api: OverlayApi; onClose: () => void; displayId?: string; onDisplay?: (id: string) => void; wallScale?: number; onWallScale?: (scale: number) => void; wallStatus?: WallStatus | null; onOpenWall?: () => void; initialSection?: SectionId }) {
  const [haUrl, setHaUrl] = useState("");
  const [token, setToken] = useState("");
  const [haStat, setHaStat] = useState("");
  const [haLast4, setHaLast4] = useState<string | null>(null);
  const [haSavedUrl, setHaSavedUrl] = useState("");
  const [llmUrl, setLlmUrl] = useState(DEFAULT_LLM);
  const [llmSavedUrl, setLlmSavedUrl] = useState(DEFAULT_LLM);
  const [llmStat, setLlmStat] = useState("");
  const [gKey, setGKey] = useState("");
  const [cKey, setCKey] = useState("");
  const [storage, setStorage] = useState<{ logsBytes: number; dataBytes: number } | null>(null);
  const [debugNote, setDebugNote] = useState("");
  const [cBase, setCBase] = useState("");
  const [oKey, setOKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState<CortexKeyStatus | null>(null);
  const [cortexKey, setCortexKey] = useState<CortexKeyStatus | null>(null);
  const [gem, setGem] = useState<{ configured: boolean; used: number; cap: number } | null>(null);
  const [groq, setGroq] = useState<GroqStatus | null>(null);
  const [groqKey, setGroqKey] = useState("");
  const [apiWorkers, setApiWorkers] = useState<Record<string, ApiWorkerStatus>>({});
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [notify, setNotify] = useState("");
  const [notifySaved, setNotifySaved] = useState("");
  const [phones, setPhones] = useState<string[]>([]);
  const [phoneButtons, setPhoneButtons] = useState("");
  const [notifyTest, setNotifyTest] = useState<string | null>(null);
  const [haResults, setHaResults] = useState<string[]>([]);
  const [claudeAccount, setClaudeAccount] = useState<string | undefined>();
  const [setup, setSetup] = useState<SetupRow[] | null>(null);
  const [setupHa, setSetupHa] = useState<Res | null>(null);
  const [orbOn, setOrbOn] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [voiceCfg, setVoiceCfg] = useState<VoiceInfo | null>(null);
  const [sttUrl, setSttUrl] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    void api.voiceGet?.().then((v) => { if (v && !isErr(v)) { setVoiceCfg(v); setSttUrl(v.sttUrl); } }).catch(() => {});
    if (typeof speechSynthesis === "undefined") return;
    const load = () => setVoices(speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en")));
    load();
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, [api]);
  const [neural, setNeural] = useState<{ installed: boolean; installing: boolean; voices: string[]; lastError: string | null } | null>(null);
  const [neuralMsg, setNeuralMsg] = useState<string | null>(null);
  useEffect(() => { void api.neuralStatus?.().then((s) => setNeural(s ?? null)).catch(() => {}); }, [api]);
  const saveVoice = (v: Partial<Pick<VoiceInfo, "sttUrl" | "speak" | "voiceName" | "neural" | "neuralVoice" | "jarvis">>) => void api.voiceSet?.(v).then((r) => { if (r && isErr(r)) setErr(r.error); else if (r) { setVoiceCfg(r); setSttUrl(r.sttUrl); } });
  useEffect(() => { void api.orbGet?.().then((o) => setOrbOn(!!o?.enabled)).catch(() => {}); }, [api]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const [w, l] = await Promise.all([api.workersList(), api.llmStatus()]);
        if (live && Array.isArray(w)) setClaudeAccount(w.find((x) => x.id === "claude-sonnet")?.account);
        if (live && Array.isArray(w)) setSetup(setupRows(w, setupHa as ConnStatus | null, l && !isErr(l) ? l as ConnStatus : null));
      } catch { /* the rest of Settings still works */ }
    };
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => { live = false; clearInterval(t); };
  }, [api, setupHa]);
  const [remoteOn, setRemoteOn] = useState(false);
  const [remoteEntity, setRemoteEntity] = useState("input_text.cortex_command");
  const [remoteSaved, setRemoteSaved] = useState({ on: false, entity: "input_text.cortex_command" });
  const [engine, setEngine] = useState<CortexEngine>("claude");
  const [auto, setAuto] = useState(false);
  const [wake, setWake] = useState(true);
  const [compact, setCompact] = useState(true);
  const [trace, setTrace] = useState<CortexTraceInfo | null>(null);
  const [allowed, setAllowed] = useState<AllowedCommandsInfo | null>(null);
  const [about, setAbout] = useState<AppInfo | null>(null);
  const [connectorWorkers, setConnectorWorkers] = useState<WorkerInfo[]>([]);
  const [connectorBusy, setConnectorBusy] = useState(false);
  const [allowedText, setAllowedText] = useState("");
  const [allowedSaved, setAllowedSaved] = useState("");
  const [allowedErrors, setAllowedErrors] = useState<AllowedCommandsInfo["rejected"]>([]);
  const [userName, setUserName] = useState("the user");
  const [userNameSaved, setUserNameSaved] = useState("the user");
  const [updSource, setUpdSource] = useState("");
  const [upd, setUpd] = useState<UpdateState | null>(null);
  const [updMsg, setUpdMsg] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [pinnedGauges, setPinnedGauges] = useState<string[]>(() => readPinnedGauges());
  const [section, setSection] = useState<SectionId>(initialSection ?? "connections");
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.updateStatus?.()).then((r) => {
      if (live && r && "available" in r) { setUpd(r); setUpdSource(r.source || ""); }
    }).catch(() => {});
    return () => { live = false; };
  }, [api]);
  const saveUpdateSource = async () => {
    setUpdMsg("");
    const r = await api.updateSetSource?.(updSource.trim());
    if (r && "available" in r) { setUpd(r); setUpdMsg(r.disabled ? "Updates are off" : "Source saved"); }
  };
  const checkUpdates = async () => {
    setUpdMsg("Checking…");
    const r = await api.updateCheck?.();
    if (r && "available" in r) { setUpd(r); setUpdMsg(r.available ? `Cortex ${r.latest?.version} is available` : r.error || "You are up to date"); }
  };
  const contentRef = useRef<HTMLDivElement>(null);
  const clickedSection = useRef<SectionId | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const groqKeyRef = useRef<HTMLInputElement>(null);
  const zaiKeyRef = useRef<HTMLInputElement>(null);
  const alibabaKeyRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const h = (await api.haStatus()) as Res | null;
        const l = (await api.llmStatus()) as Res | null;
        if (!live) return;
        if (h && !isErr(h)) {
          setHaStat(fmt(h)); setHaLast4(h.last4 ?? null);
          setSetupHa(h);
          setHaResults([haResult("Last push", h.lastPush), haResult("Last sensor update", h.lastSensor)].filter((x): x is string => !!x));
          if (h.url) { setHaUrl(h.url); setHaSavedUrl(h.url); }
        }
        if (l && !isErr(l)) { if (l.url) { setLlmUrl(l.url); setLlmSavedUrl(l.url); } setLlmStat(l.status ?? ""); }
      } catch { /* dialog still works without current status */ }
      try {
        const st = await api.debugStorage?.();
        if (live && st && !isErr(st)) setStorage(st);
        const ok = await api.openaiKeyStatus?.();
        if (live && ok && !isErr(ok)) setOpenaiKey(ok);
        const ck = await api.cortexKeyStatus?.();
        if (live && ck && !isErr(ck)) { setCortexKey(ck); setCBase(ck.baseUrl ?? ""); }
        const g = await api.geminiStatus?.();
        if (live && g && !isErr(g)) setGem(g);
        const q = await api.groqStatus?.();
        if (live && q && !isErr(q)) setGroq(q);
        const [z, a] = await Promise.all([api.apiWorkerStatus?.("zai"), api.apiWorkerStatus?.("alibaba")]);
        if (live) {
          if (z && !isErr(z)) setApiWorkers((prev) => ({ ...prev, zai: z }));
          if (a && !isErr(a)) setApiWorkers((prev) => ({ ...prev, alibaba: a }));
        }
        void api.haNotifyServices?.().then((p) => { if (live && p && !isErr(p)) setPhones(p.services); }).catch(() => {});
        void api.haActionsStatus?.().then((a) => { if (live && a) setPhoneButtons(a.state); }).catch(() => {});
        const n = await api.haNotifyGet?.();
        if (live && n && !isErr(n)) { setNotify(n.service ?? ""); setNotifySaved(n.service ?? ""); }
      } catch { /* optional sections stay empty */ }
      try {
        const e = await api.cortexGetEngine?.();
        if (live && e && !isErr(e)) { setEngine(e.engine); setAuto(e.auto); setWake(e.wake !== false); setCompact(e.compact !== false); }
      } catch { /* engine section keeps defaults */ }
      try {
        const p = await api.profileGet?.();
        if (live && p && !isErr(p)) { setUserName(p.userName); setUserNameSaved(p.userName); }
      } catch { /* profile keeps the neutral default */ }
      try {
        const a = await api.allowedGet?.();
        if (live && a && !isErr(a)) {
          setAllowed(a);
          setAllowedText(a.commands.join("\n"));
          setAllowedSaved(a.commands.join("\n"));
        }
      } catch { /* allowed-commands card stays empty */ }
      try {
        const a = await api.appInfo?.();
        if (live && a && !isErr(a)) setAbout(a);
      } catch { /* About stays unavailable */ }
      try {
        const ws = await api.workersList();
        if (live && Array.isArray(ws)) setConnectorWorkers(ws);
      } catch { /* connector status remains empty */ }
      try {
        const d = await api.debugGet?.();
        if (live && d && !isErr(d)) setTrace(d);
      } catch { /* debug section keeps defaults */ }
      try {
        const r = await api.haRemoteGet();
        if (live && r && !isErr(r)) { setRemoteOn(r.enabled); setRemoteEntity(r.entity); setRemoteSaved({ on: r.enabled, entity: r.entity }); }
      } catch { /* remote section keeps defaults */ }
    })();
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    let live = true;
    void Promise.resolve(api.winDisplays?.()).then((r) => { if (live && Array.isArray(r)) setDisplays(r); }).catch(() => {});
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const refreshConnectorStatus = async () => {
    if (connectorBusy) return;
    setConnectorBusy(true); setErr(null);
    try {
      const r = api.connectorsRefresh ? await api.connectorsRefresh() : await api.workersList();
      if (Array.isArray(r)) setConnectorWorkers(r);
      else if (isErr(r)) setErr(r.error);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setConnectorBusy(false); }
  };

  const run = async (call: () => Promise<unknown>, set: (s: string) => void, clearToken = false, onOk?: (r: Res) => void) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = (await call()) as Res | ErrorResult | null;
      if (isErr(r)) setErr(r.error);
      else if (r) { set(fmt(r)); onOk?.(r); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { if (clearToken) setToken(""); setBusy(false); }
  };

  /** Checked against OpenAI before it is saved; only configured/last4 come back. */
  const saveOpenaiKey = async (call: () => Promise<unknown> | undefined) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = (await call()) as CortexKeyStatus | ErrorResult | null;
      if (isErr(r)) setErr(r.error); else if (r) setOpenaiKey(r);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setOKey(""); setBusy(false); }
  };
  /** Checked against Anthropic before it is saved; only configured/last4 come back. */
  const saveCortexKey = async (call: () => Promise<unknown> | undefined) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = (await call()) as CortexKeyStatus | ErrorResult | null;
      if (isErr(r)) setErr(r.error); else if (r) setCortexKey(r);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setCKey(""); setBusy(false); }
  };
  /** The key goes in once and is cleared right after the call; only configured/used/cap come back. */
  const saveGemini = async (call: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = (await call()) as typeof gem | ErrorResult | null;
      if (isErr(r)) setErr(r.error); else if (r) setGem(r);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setGKey(""); setBusy(false); }
  };
  const saveGroq = async (call: () => Promise<unknown> | undefined, onOk?: (r: GroqStatus) => void) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = (await call()) as GroqStatus | ErrorResult | null;
      if (isErr(r)) setErr(r.error); else if (r) { setGroq(r); onOk?.(r); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setGroqKey(""); setBusy(false); }
  };
  const saveGroqSummary = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await (api.groqSummarySet?.({ enabled }) ?? Promise.resolve(null));
      if (isErr(r)) setErr(r.error); else if (r) setGroq(r);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };
  const saveGroqProbe = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await (api.groqUsageProbeSet?.(enabled) ?? Promise.resolve(null));
      if (isErr(r)) setErr(r.error); else if (r) setGroq(r);
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };
  const saveApiWorkerKey = async (id: "zai" | "alibaba", call: () => Promise<ApiWorkerStatus | ErrorResult | null> | undefined) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await call();
      if (isErr(r)) setErr(r.error); else if (r) setApiWorkers((prev) => ({ ...prev, [id]: r }));
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setApiKeys((prev) => ({ ...prev, [id]: "" })); setBusy(false); }
  };
  const toggleApiWorker = async (id: "zai" | "alibaba", on: boolean) => {
    if (busy) return;
    setBusy(true); setErr(null);
    const before = apiWorkers[id];
    setApiWorkers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id]!, enabled: on } } : prev));
    try {
      const r = await api.apiWorkerSetEnabled?.(id, on);
      if (isErr(r)) { setErr(r.error); if (before) setApiWorkers((prev) => ({ ...prev, [id]: before })); }
      else if (r) setApiWorkers((prev) => ({ ...prev, [id]: r }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "request failed");
      if (before) setApiWorkers((prev) => ({ ...prev, [id]: before }));
    } finally { setBusy(false); }
  };
  const toggleGauge = (id: string) => {
    const next = pinnedGauges.includes(id) ? pinnedGauges.filter((x) => x !== id) : [...pinnedGauges, id];
    if (next.length) setPinnedGauges(writePinnedGauges(next));
  };
  const saveNotify = async () => {
    if (busy) return;
    const name = notify.trim();
    if (name && !/^[a-z0-9_]+$/.test(name)) { setErr("Notify service must be lowercase letters, digits and underscores"); return; }
    setBusy(true); setErr(null);
    let saved: string | null = null;
    try {
      const r = await api.haNotifySet(name);
      if (isErr(r)) setErr(r.error); else if (r) { saved = r.service ?? ""; setNotify(saved); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { if (saved !== null) setNotifySaved(saved); setBusy(false); }
  };

  const applyEngine = async (call: () => Promise<{ engine: CortexEngine; auto: boolean } | ErrorResult | null>) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await call();
      if (isErr(r)) setErr(r.error); else if (r) { setEngine(r.engine); setAuto(r.auto); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };

  const saveAllowed = async () => {
    if (busy) return;
    setBusy(true); setErr(null); setAllowedErrors([]);
    try {
      const r = await (api.allowedSave?.(allowedText.split(/\r?\n/)) ?? Promise.resolve(null));
      if (isErr(r)) setErr(r.error);
      else if (r) { setAllowed(r); setAllowedText(r.commands.join("\n")); setAllowedSaved(r.commands.join("\n")); setAllowedErrors(r.rejected || []); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };
  const allowedDirty = allowedText !== allowedSaved;
  const saveUserName = async () => {
    if (busy) return;
    const name = userName.trim();
    if (!name || name.length > 50) { setErr("Name must be 1-50 characters"); return; }
    setBusy(true); setErr(null);
    let saved: string | null = null;
    try {
      const r = await (api.profileSetUserName?.(name) ?? Promise.resolve(null));
      if (isErr(r)) setErr(r.error); else if (r) { saved = r.userName; setUserName(r.userName); }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { if (saved !== null) setUserNameSaved(saved); setBusy(false); }
  };

  const applyTrace = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.debugSet?.(enabled);
      if (isErr(r)) setErr(r.error);
      else if (r) setTrace(r);
      else setTrace((t) => (t ? { ...t, enabled } : null));
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };

  const saveRemote = async () => {
    if (busy) return;
    const entity = remoteEntity.trim();
    if (!/^input_text\.[a-z0-9_]+$/.test(entity)) { setErr("Entity id must look like input_text.cortex_command"); return; }
    setBusy(true); setErr(null);
    let saved: { on: boolean; entity: string } | null = null;
    try {
      const r = await api.haRemoteSet({ entity, enabled: remoteOn });
      if (isErr(r)) setErr(r.error); else if (r) { setRemoteOn(r.enabled); setRemoteEntity(r.entity); saved = { on: r.enabled, entity: r.entity }; }
    } catch (e) { setErr(e instanceof Error ? e.message : "request failed"); }
    finally { if (saved) setRemoteSaved(saved); setBusy(false); }
  };

  const nav: { id: SectionId; label: string }[] = [
    { id: "setup", label: "Setup check" },
    { id: "connections", label: "Connections" },
    { id: "cortex", label: "Cortex" },
    { id: "providers", label: "Providers" },
    { id: "editors", label: "Editors" },
    { id: "remote", label: "Remote access" },
    ...(onDisplay && displays.length > 0 ? [{ id: "display" as const, label: "Display" }] : []),
    { id: "about", label: "About" },
  ];
  const go = (id: SectionId) => {
    setSection(id);
    clickedSection.current = id;
    contentRef.current?.querySelector(`#settings-${id}`)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };
  useEffect(() => {
    if (!initialSection) return;
    const t = window.setTimeout(() => go(initialSection), 0);
    return () => window.clearTimeout(t);
  }, [initialSection]);
  const sectionKey = nav.map((item) => item.id).join("|");
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    const onScroll = () => {
      if (clickedSection.current) return;
      const top = root.getBoundingClientRect().top;
      let active = nav[0]?.id ?? "connections";
      for (const item of nav) {
        const el = root.querySelector<HTMLElement>(`#settings-${item.id}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height > 0 && rect.top <= top + 24) active = item.id;
      }
      setSection(active);
    };
    const release = () => { clickedSection.current = null; };
    onScroll();
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", release, { passive: true });
    root.addEventListener("touchstart", release, { passive: true });
    root.addEventListener("pointerdown", release);
    root.addEventListener("keydown", release);
    return () => {
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", release);
      root.removeEventListener("touchstart", release);
      root.removeEventListener("pointerdown", release);
      root.removeEventListener("keydown", release);
    };
  }, [sectionKey]);

  const haDirty = haUrl.trim() !== haSavedUrl || token.length > 0;
  const haLine = haLast4
    ? `${haStat ? haStat.charAt(0).toUpperCase() + haStat.slice(1) : "Saved"} · token ••••${haLast4}`
    : haStat ? `Status: ${haStat}` : "Not configured";
  const notifyDirty = notify.trim() !== notifySaved;
  const groqDirty = groqKey.length > 0;
  const zai = apiWorkers.zai;
  const alibaba = apiWorkers.alibaba;
  const zaiDirty = (apiKeys.zai ?? "").length > 0;
  const alibabaDirty = (apiKeys.alibaba ?? "").length > 0;
  const llmDirty = llmUrl.trim() !== llmSavedUrl;
  const remoteDirty = remoteOn !== remoteSaved.on || remoteEntity !== remoteSaved.entity;
  const userNameDirty = userName.trim() !== userNameSaved;

  return (
    <div className="settings-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-label="Settings">
        <header className="settings-head">
          <span className="settings-mark" aria-hidden="true"><SlidersHorizontal size={18} /></span>
          <div className="settings-heading">
            <span className="settings-eyebrow">Cortex configuration</span>
            <h2>Settings</h2>
            <p>Connections, routing, and provider access.</p>
          </div>
          <button type="button" className="settings-close" aria-label="Close settings" onClick={onClose}><X size={17} /></button>
        </header>
        {err && (
          <div className="settings-error" role="alert">
            <span>{err}</span>
            <button type="button" aria-label="Dismiss error" onClick={() => setErr(null)}><X size={14} /></button>
          </div>
        )}
        <div className="settings-body">
          <nav className="settings-nav" aria-label="Settings sections">
            <span className="settings-nav-title">Configure</span>
            {nav.map((item) => (
              <button key={item.id} type="button" aria-current={section === item.id ? "true" : undefined} onClick={() => go(item.id)}>
                {item.label}
              </button>
            ))}
          </nav>
          <div className="settings-content" ref={contentRef}>
            <section className="settings-section" id="settings-setup" aria-labelledby="settings-setup-title">
              <div className="settings-section-head">
                <span className="settings-index">00</span>
                <div><h3 id="settings-setup-title">Setup check</h3><p>What works on this PC, and what to install or sign in to for the rest.</p></div>
              </div>
              <div className="settings-card">
                <div className="settings-actions"><button type="button" className="settings-btn secondary" disabled={!api.workersRecheck || busy} onClick={() => { setSetup(null); void api.workersRecheck?.().then(async (w) => { const l = await api.llmStatus(); if (Array.isArray(w)) setSetup(setupRows(w, setupHa as ConnStatus | null, l && !isErr(l) ? l as ConnStatus : null)); }); }}>Check again</button><span className="settings-note">{copied ? `Copied "${copied}": paste it into a terminal, then press Check again.` : "After installing a CLI, press this instead of restarting."}</span></div>
                {!setup ? <p className="settings-note">Checking...</p> : (
                  <ul className="settings-setup">
                    {setup.map((row) => (
                      <li key={row.id} className={`is-${row.state}`}>
                        <span className="settings-setup-dot" aria-hidden="true" />
                        <strong>{row.label}</strong>
                        <span>{row.detail}</span>
                        {row.fix && <small>{row.fix}</small>}
                        {(row.cmd || row.signIn) && (
                          <span className="settings-setup-actions">
                            {row.cmd && <button type="button" className="settings-btn secondary" onClick={() => void (api.clipboardWrite ? api.clipboardWrite(row.cmd!) : navigator.clipboard.writeText(row.cmd!).then(() => true)).then((ok) => { if (ok) setCopied(row.cmd!); else setErr(`Could not copy; run: ${row.cmd}`); }).catch(() => setErr(`Could not copy; run: ${row.cmd}`))} title="Paste it into a terminal, then press Check again">{row.cmdLabel ?? "Copy install command"}</button>}
                            {row.signIn && <button type="button" className="settings-btn secondary" title="Opens this worker in a Cortex terminal; a first run asks you to sign in there" onClick={() => void api.paneOpen(row.id).then((r) => { if (r && isErr(r)) setErr(r.error); else onClose(); })}>Sign in</button>}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            <section className="settings-section" id="settings-connections" aria-labelledby="settings-connections-title">
              <div className="settings-section-head">
                <span className="settings-index">01</span>
                <div><h3 id="settings-connections-title">Connections</h3><p>Connect Home Assistant and choose where Cortex sends job notifications.</p></div>
              </div>
              <form className="settings-card" onSubmit={(e) => {
                e.preventDefault();
                void run(() => api.haConfigure({ url: haUrl.trim(), token }), setHaStat, true, (r) => {
                  setHaLast4(r.last4 ?? null); setHaSavedUrl(r.url ?? haUrl.trim()); setHaUrl(r.url ?? haUrl.trim());
                });
              }}>
                <div className="settings-grid">
                  <label className="settings-field"><span>Home Assistant URL</span><input value={haUrl} onChange={(e) => setHaUrl(e.target.value)} placeholder="http://homeassistant.local:8123" autoComplete="off" spellCheck={false} /></label>
                  <label className="settings-field"><span>Access token</span><input ref={tokenRef} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
                </div>
                <p className="settings-status" aria-live="polite">{haLine}</p>
                {haResults.map((t) => <p key={t} className="settings-note">{t}</p>)}
                <div className="settings-actions">
                  {haLast4 && <button type="button" className="settings-btn secondary" aria-label="Replace Home Assistant token" onClick={() => tokenRef.current?.focus()}>Replace</button>}
                  <SaveButton type="submit" ariaLabel="Save Home Assistant" dirty={haDirty} busy={busy} invalid={!haUrl.trim() || !token} hint="Enter URL and token">Save</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Home Assistant" disabled={busy} onClick={() => { setHaUrl(""); setToken(""); void run(() => api.haClear(), setHaStat, true, (r) => { setHaLast4(r.last4 ?? null); setHaSavedUrl(""); }); }}>Clear</button>
                </div>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveNotify(); }}>
                <div className="settings-card-head"><h4>Notifications</h4><p>Phone pushes for decisions (with one button per option), run results and Cortex problems. Pick your phone (the Home Assistant companion app must be installed and signed in). Tapping a button answers the card directly; no automation is needed.</p></div>
                <label className="settings-field"><span>Notify service</span><input list="ha-phones" value={notify} onChange={(e) => setNotify(e.target.value)} placeholder={phones[0] ?? "mobile_app_my_phone"} autoComplete="off" spellCheck={false} /></label>
                <datalist id="ha-phones">{phones.map((p) => <option key={p} value={p} />)}</datalist>
                <p className="settings-status" aria-live="polite">{phones.length ? `Phones found: ${phones.join(", ")}` : "No phone found yet: connect Home Assistant above, then reopen Settings."}{notifySaved ? ` · Phone buttons: ${({ listening: "live", connecting: "connecting", "auth-failed": "token rejected", error: "reconnecting", off: "off" } as Record<string, string>)[phoneButtons] ?? phoneButtons}` : ""}</p>
                <div className="settings-actions">
                  <SaveButton type="submit" ariaLabel="Save notify service" dirty={notifyDirty} busy={busy}>Save</SaveButton>
                  <button type="button" className="settings-btn secondary" disabled={!notifySaved || busy} onClick={() => { setNotifyTest("Sending..."); void api.haNotifyTest?.().then((r) => setNotifyTest(r?.sent ? `Sent to notify.${r.service}` : `Not sent${r?.last && !r.last.ok ? ` (${r.last.reason ?? (r.last.status ? `HTTP ${r.last.status}` : "no answer")})` : ""}: check the service name and the Home Assistant connection`)).catch(() => setNotifyTest("Not sent")); }}>Send test</button>
                </div>
                {notifyTest && <p className="settings-note" role="status">{notifyTest}</p>}
              </form>
            </section>

            <section className="settings-section" id="settings-cortex" aria-labelledby="settings-cortex-title">
              <div className="settings-section-head">
                <span className="settings-index">02</span>
                <div><h3 id="settings-cortex-title">Cortex</h3><p>Choose the active advisor and decide how much of its session is kept for debugging.</p></div>
              </div>
              <div className="settings-card">
                <label className="settings-field"><span>Engine</span>
                  <select value={engine} disabled={busy} onChange={(e) => { const next = e.target.value as CortexEngine; if (confirmEngine(next, claudeAccount)) void applyEngine(() => api.cortexSetEngine(next)); }}>
                    <option value="claude-fable">Claude Fable 5.2 (strongest; for Max and Ultra plans)</option>
                    <option value="claude">Claude (Opus 5.5)</option>
                    <option value="claude-sonnet">Claude Sonnet 5.5 (cheaper)</option>
                    <option value="copilot">GitHub Copilot: Sonnet 5.5 (monthly credits)</option>
                    <option value="freebuff">Freebuff (DeepSeek V4.1 Flash, experimental)</option>
                    <option value="codex">Codex (GPT-5.6 Terra)</option>
                  </select>
                </label>
                {claudeAccount && engine.startsWith("claude") && <p className="settings-note">Signed in with: {claudeAccount}.</p>}
                <label className="settings-check"><input type="checkbox" checked={auto} disabled={busy} onChange={(e) => void applyEngine(() => api.cortexSetAuto(e.target.checked))} /><span>Switch automatically when Claude hits its limit: Copilot (Sonnet 5.5) until 85% of the month, then Freebuff. Back to Claude when its 5-hour window resets. Fable steps down to Opus at half of the week, and is never picked automatically.</span></label>
                <label className="settings-check"><input type="checkbox" checked={wake} disabled={busy} onChange={(e) => void applyEngine(() => api.cortexSetWake(e.target.checked))} /><span>Wake Cortex when a job finishes (it rests instead of waiting)</span></label>
                <label className="settings-check"><input type="checkbox" checked={compact} disabled={busy || !api.cortexSetCompact} onChange={(e) => { const on = e.target.checked; setCompact(on); void api.cortexSetCompact?.(on); }} /><span>Compact Cortex's context automatically when it is idle and over about 100k tokens (each call re-reads it)</span></label>
                <label className="settings-check"><input type="checkbox" checked={orbOn} disabled={!api.orbSet} onChange={(e) => { const on = e.target.checked; setOrbOn(on); void api.orbSet?.(on); }} /><span>Show the floating status orb (always on top; click it to open Cortex, drag it to move)</span></label>
                <p className="settings-note">Changing the engine restarts only the Cortex pane. The conversation does not carry over; .cortex/plan.md holds run state. Freebuff is experimental: it opens a Freebuff session on DeepSeek V4.1 Flash and spends plan hours; it temporarily adds Cortex to .agents/mcp.json and restores it when the engine changes.</p>
              </div>
              <div className="settings-card" id="settings-connectors" aria-label="Editor connectors">
                <div className="settings-card-head settings-card-head-row">
                  <div><h4>Editor connectors</h4><p>Read-only registration and reachability. Cortex does not rewrite Claude, Freebuff or project configuration here. “Ready” requires a successful reachability check; registered does not mean live.</p></div>
                  <button type="button" className="settings-btn secondary" aria-label="Refresh connector status" disabled={connectorBusy} onClick={() => void refreshConnectorStatus()}>{connectorBusy ? "Refreshing…" : "Refresh"}</button>
                </div>
                {connectorWorkers.length === 0 ? <p className="settings-note">No worker connector status is available yet.</p> : (
                  <ul className="settings-connector-list" aria-label="Worker connector status">
                    {connectorWorkers.flatMap((w) => (w.connectors || []).filter((c) => c.power).map((c) => (
                      <li key={`${w.id}:${c.name}`}>
                        <strong>{w.label} · {c.name}</strong>
                        <span>{c.status}</span>
                        {c.reason && <p>{c.reason}</p>}
                        {c.sourceWarning && <p className="settings-connector-warning"><strong>Source warning:</strong> {c.sourceWarning}</p>}
                      </li>
                    )))}
                  </ul>
                )}
                <p className="settings-note">Unreal: <code>{about?.projectPath ? `${about.projectPath}\\.mcp.json` : "<project>\\.mcp.json"}</code>. Blender: Claude Desktop's <code>claude_desktop_config.json</code> (including the current Claude-Data profile) and Claude settings. Freebuff: its own <code>%USERPROFILE%\\.freebuff\\mcp.json</code>.</p>
                <p className="settings-note">An editor that is closed is reported as offline, not as invalid configuration. Start Unreal or Blender only when the current work needs it.</p>
                <p className="settings-note">Cortex can recover an appended Claude Desktop connector block for its own jobs, but that does not make the file valid or mean Claude Desktop can load it. If Claude Desktop itself ignores a connector, repair its JSON separately.</p>
              </div>
              <div className="settings-card" aria-label="Voice">
                <div className="settings-card-head"><strong>Voice</strong></div>
                <p className="settings-note">Talk to Cortex with the mic button or Ctrl+Space (press again to send). Esc stops it speaking. {voiceCfg?.engine === "groq" ? "Speech goes to Groq's Whisper with your Groq key (the audio leaves this PC); set a local speech server to keep it here." : voiceCfg?.engine === "local" ? "Speech is turned into text by your local speech server." : "Set a local speech server (OpenAI-compatible, e.g. faster-whisper) or save a Groq key to use the mic."}</p>
                <label className="settings-field"><span>Local speech server URL (optional)</span><input value={sttUrl} onChange={(e) => setSttUrl(e.target.value)} onBlur={() => { if (sttUrl.trim() !== (voiceCfg?.sttUrl ?? "")) saveVoice({ sttUrl }); }} placeholder="http://127.0.0.1:8001" autoComplete="off" spellCheck={false} /></label>
                <label className="settings-check"><input type="checkbox" checked={voiceCfg?.speak ?? true} disabled={!api.voiceSet} onChange={(e) => saveVoice({ speak: e.target.checked })} /><span>Read Cortex's messages out loud</span></label>
                <label className="settings-check"><input type="checkbox" checked={voiceCfg?.jarvis !== false} disabled={!api.voiceSet} onChange={(e) => saveVoice({ jarvis: e.target.checked })} /><span>JARVIS style: a polished, slightly processed AI voice and a measured "Sir," before results and decisions</span></label>
                <label className="settings-field"><span>Reading voice (reads whole messages; a sound pack below adds JARVIS clips before them)</span>
                  <select value={voiceCfg?.voiceName ?? ""} onChange={(e) => saveVoice({ voiceName: e.target.value })}>
                    <option value="">Automatic (British male when installed)</option>
                    {voices.map((v) => <option key={v.name} value={v.name}>{v.name} ({v.lang})</option>)}
                  </select>
                </label>
                <button type="button" className="settings-btn secondary" onClick={async () => { const clip = voiceCfg?.packName ? await api.voiceClip?.("session.start") : null; if (clip) { const a = new Audio(clip); await new Promise<void>((done) => { a.onended = () => done(); a.onerror = () => done(); void a.play().catch(() => done()); }); } if (typeof speechSynthesis === "undefined") return; speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance("Good evening. All systems are running, and nothing needs you right now."); const v = pickVoice(speechSynthesis.getVoices(), voiceCfg?.voiceName ?? ""); if (v) u.voice = v; speechSynthesis.speak(u); }}>Test voice</button>
                <div className="settings-field"><span>Sound pack (optional, CESP / OpenPeon folder with openpeon.json)</span>
                  <p className="settings-note">{voiceCfg?.packName ? `Using ${voiceCfg.packName}: a clip plays for each event, then the message is read out.` : voiceCfg?.packError ? `Pack not usable: ${voiceCfg.packError}` : "No pack: messages are read out in the system voice only."}</p>
                  <div className="settings-actions">
                    <button type="button" className="settings-btn secondary" disabled={!api.voicePack} onClick={() => void api.voicePack?.().then((r) => { if (r && isErr(r)) setErr(r.error); else if (r) setVoiceCfg(r); })}>Choose folder…</button>
                    {voiceCfg?.packDir && <button type="button" className="settings-btn secondary" onClick={() => void api.voicePack?.(true).then((r) => { if (r && !isErr(r)) setVoiceCfg(r); })}>Remove</button>}
                    {voiceCfg?.packName && <button type="button" className="settings-btn secondary" onClick={() => void api.voiceClip?.("task.complete").then((u) => { if (!u) { setErr("The pack has no clip for that event"); return; } void new Audio(u).play().catch((e: unknown) => setErr(`Could not play the clip: ${e instanceof Error ? e.message : "blocked"}`)); })}>Play a clip</button>}
                  </div>
                </div>
                <div className="settings-field"><span>Neural British voice (Kokoro, offline after setup)</span>
                  {!neural?.installed ? (
                    <>
                      <p className="settings-note">A natural-sounding British male voice that runs on this PC. Install downloads about 300 MB once (the kokoro-js package from npm, then its 90 MB model from Hugging Face on first use) and needs Node.js.</p>
                      <div className="settings-actions"><button type="button" className="settings-btn secondary" disabled={!api.neuralInstall || neural?.installing} onClick={() => { setNeuralMsg("Installing, this can take a few minutes…"); setNeural((n) => (n ? { ...n, installing: true } : n)); void api.neuralInstall?.().then(async (r) => { setNeuralMsg(r?.error ? `Install failed: ${r.error}` : "Installed. The first sentence also downloads the model."); setNeural((await api.neuralStatus?.()) ?? null); }); }}>{neural?.installing ? "Installing…" : "Install neural voice"}</button></div>
                    </>
                  ) : (
                    <>
                      <label className="settings-check"><input type="checkbox" checked={!!voiceCfg?.neural} onChange={(e) => saveVoice({ neural: e.target.checked })} /><span>Read messages in the neural voice</span></label>
                      <div className="settings-actions">
                        <select value={voiceCfg?.neuralVoice ?? "bm_george"} aria-label="Neural voice" onChange={(e) => saveVoice({ neuralVoice: e.target.value })}>
                          {(neural.voices.length ? neural.voices : ["bm_george"]).map((v) => <option key={v} value={v}>{v.replace(/^bm_/, "").replace(/^./, (c) => c.toUpperCase())} (British male)</option>)}
                        </select>
                        <button type="button" className="settings-btn secondary" onClick={() => { setNeuralMsg("Speaking (the first time loads the model)…"); void api.neuralSpeak?.("Good evening, sir. All systems are running, and nothing needs you right now.", voiceCfg?.neuralVoice).then((r) => { if (r?.url) { setNeuralMsg(null); const a = new Audio(r.url); routeVoice(a, voiceCfg?.jarvis !== false); void a.play(); } else setNeuralMsg(`Could not speak: ${r?.error ?? "no answer"}`); }); }}>Test neural voice</button>
                      </div>
                    </>
                  )}
                  {(neuralMsg || neural?.lastError) && <p className="settings-note">{neuralMsg ?? neural?.lastError}</p>}
                </div>
                <p className="settings-note">More British voices: Windows Settings, Time and language, Speech, Manage voices, add English (United Kingdom).</p>
              </div>
              <div className="settings-card">
                <div className="settings-card-head"><h4>Allowed commands</h4><p>Shell power can run git reads and these command prefixes. Enforcement depends on the worker; this list is not a universal block. One per line; saving uses the same sanitizer as shell power.</p></div>
                <ul className="settings-allowed-enforcement" aria-label="Allowed-command enforcement by worker">
                  <li title="Claude receives this list as allowed Bash tool permissions; other Bash commands are denied."><strong>Claude</strong><span>enforced through tool permissions</span></li>
                  <li title="Cortex appends this list to the task and reviews recorded commands after the run; it cannot intercept a command before it executes."><strong>Freebuff</strong><span>advisory task instruction plus post-run command review</span></li>
                  <li title="Codex runs in its own sandbox. Cortex does not pass this list to the Codex adapter, so it is advisory, not a pre-execution block."><strong>Codex</strong><span>sandboxed; list is advisory</span></li>
                </ul>
                <label className="settings-field"><span>Allowed commands (one per line)</span>
                  <textarea value={allowedText} onChange={(e) => setAllowedText(e.target.value)} rows={5} spellCheck={false} placeholder="Tools/Validation/validate_all.cmd" />
                </label>
                {allowed?.file && <p className="settings-note">File: {allowed.file}</p>}
                {allowed?.hint && <p className="settings-note">{allowed.hint}</p>}
                {allowed?.error && <p className="settings-status settings-status-error" role="alert">File error: {allowed.error}</p>}
                {allowed?.truncated && <p className="settings-status settings-status-error" role="alert">Only the first 50 commands are kept.</p>}
                {allowedErrors.length > 0 && <div className="settings-status settings-status-error" role="alert">{allowedErrors.map((x, i) => <p key={`${x.index}-${i}`}>Ignored “{x.command}”: {x.reason}</p>)}</div>}
                {allowed?.entries?.length ? <ul className="settings-allowed-list" aria-label="Allowed command files">{allowed.entries.map((entry, i) => <li key={`${entry.command}-${i}`} className={entry.resolves ? "settings-allowed-ok" : "settings-allowed-missing"}><code>{entry.command}</code><span>{entry.resolves ? `file: ${entry.file}` : "missing file"}</span></li>)}</ul> : null}
                <div className="settings-actions"><SaveButton ariaLabel="Save allowed commands" dirty={allowedDirty} busy={busy} onClick={() => void saveAllowed()}>Save commands</SaveButton></div>
              </div>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveUserName(); }}>
                <div className="settings-card-head"><h4>Your name</h4><p>Used in the Cortex prompt when it addresses you. Defaults to the neutral “the user”.</p></div>
                <label className="settings-field"><span>Display name</span><input value={userName} maxLength={50} onChange={(e) => setUserName(e.target.value)} autoComplete="off" spellCheck={false} /></label>
                <p className="settings-note">The current CORTEX.md is refreshed the next time a project or engine starts.</p>
                <div className="settings-actions"><SaveButton type="submit" ariaLabel="Save user name" dirty={userNameDirty} busy={busy} invalid={!userName.trim() || userName.trim().length > 50} hint="Enter a name of 1-50 characters">Save name</SaveButton></div>
              </form>
              <div className="settings-card">
                <div className="settings-card-head"><h4>App updates</h4><p>New versions come from the Cortex releases on GitHub, or from a folder or https URL that holds latest.json and the installer. Empty turns checks off; nothing installs without clicking Restart to update.</p></div>
                <label className="settings-field"><span>Update source (folder or https URL)</span><input value={updSource} onChange={(e) => setUpdSource(e.target.value)} placeholder="https://github.com/owner/repo/releases/latest/download" autoComplete="off" spellCheck={false} /></label>
                <p className="settings-status" aria-live="polite">{upd?.disabled ? "Updates off" : upd?.error ? `Check failed: ${upd.error}` : upd?.available ? `Cortex ${upd.latest?.version} available` : `Current ${upd?.current ?? "-"}`}</p>
                {upd?.idleSession && <p className="settings-note">The Cortex session is idle. Updating closes it, then reopens your project with these settings.</p>}
                {updMsg && <p className="settings-note">{updMsg}</p>}
                <div className="settings-actions">
                  <button type="button" className="settings-btn secondary" disabled={busy} onClick={() => void saveUpdateSource()}>Save source</button>
                  <button type="button" className="settings-btn secondary" disabled={busy || !upd || upd.disabled} onClick={() => void checkUpdates()}>Check now</button>
                </div>
              </div>
              <div className="settings-card">
                <div className="settings-card-head"><h4>Debug transcript</h4><p>Raw terminal output, typed prompts and engine/job events. Hidden model reasoning is not available. The log may contain project code and prompts.</p></div>
                <label className="settings-check"><input type="checkbox" checked={trace?.enabled ?? true} disabled={busy} onChange={(e) => void applyTrace(e.target.checked)} /><span>Save visible Cortex chat for debugging</span></label>
                {trace?.file && <p className="settings-status" aria-live="polite">{trace.file}</p>}
                {trace?.error && <p className="settings-status settings-status-error" role="alert">Log error: {trace.error}</p>}
                <div className="settings-actions">
                  <button type="button" className="settings-btn secondary" aria-label="Open latest Cortex log" disabled={busy || !api.debugOpenFile} onClick={() => void api.debugOpenFile?.()}>Open latest log</button>
                  <button type="button" className="settings-btn secondary" aria-label="Open Cortex logs folder" disabled={busy || !api.debugOpen} onClick={() => void api.debugOpen?.()}>Open logs folder</button>
                </div>
                <p className="settings-status" aria-live="polite">{storage ? `Logs ${mb(storage.logsBytes)} · other app data ${mb(storage.dataBytes)}` : ""}{debugNote ? ` · ${debugNote}` : ""}</p>
                <div className="settings-actions">
                  <button type="button" className="settings-btn secondary" aria-label="Save debug bundle" disabled={busy || !api.debugBundle} title="One text file with a health check and recent logs, keys and emails removed, for a bug report" onClick={() => void api.debugBundle?.().then((r) => { if (r && !isErr(r) && r.path) setDebugNote(`saved ${r.path}`); else if (isErr(r)) setErr(r.error); })}>Save debug bundle</button>
                  <button type="button" className="settings-btn secondary" aria-label="Clear old logs" disabled={busy || !api.debugClearLogs} onClick={() => void api.debugClearLogs?.().then((r) => { if (r && !isErr(r)) { setStorage(r); setDebugNote(`removed ${r.removed} old log${r.removed === 1 ? "" : "s"}`); } })}>Clear old logs</button>
                </div>
              </div>
            </section>

            <section className="settings-section" id="settings-providers" aria-labelledby="settings-providers-title">
              <div className="settings-section-head">
                <span className="settings-index">03</span>
                <div><h3 id="settings-providers-title">Providers</h3><p>Optional keys unlock images, summaries, and a local fallback. Keys are stored in OS secure storage.</p></div>
              </div>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveCortexKey(() => api.cortexKeyConfigure?.(cKey, { baseUrl: cBase })); }}>
                <div className="settings-card-head"><h4>Anthropic (Claude engine and workers)</h4><p>Optional. With no key, Claude Code uses its own login (your subscription). A saved key is billed per token to your Anthropic API account and applies the next time Cortex or a Claude job starts.</p></div>
                <label className="settings-field"><span>Anthropic API key</span><input type="password" value={cKey} onChange={(e) => setCKey(e.target.value)} autoComplete="off" placeholder="sk-ant-..." /></label>
                <label className="settings-field"><span>Gateway URL (optional)</span><input type="url" value={cBase} onChange={(e) => setCBase(e.target.value)} autoComplete="off" placeholder="Leave empty for Anthropic" /></label>
                <p className="settings-status" aria-live="polite">{cortexKey?.configured ? `Saved · ••••${cortexKey.last4 ?? ""} · ${cortexKey.baseUrl ? `gateway ${cortexKey.baseUrl}` : "checked with Anthropic"}` : "No key · using Claude Code login"}</p>
                <label className="settings-check"><input type="checkbox" checked={!!cortexKey?.workers} disabled={busy || !cortexKey?.configured} onChange={(e) => { const on = e.target.checked; void saveCortexKey(() => api.cortexKeyWorkers?.(on)); }} /><span>Also use it for Sonnet and Haiku worker jobs</span></label>
                <div className="settings-actions">
                  <SaveButton type="submit" ariaLabel="Save Cortex key" dirty={!!cKey} busy={busy} invalid={!cKey} hint="Enter a key">Check and save</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Cortex key" disabled={busy || !cortexKey?.configured} onClick={() => void saveCortexKey(() => api.cortexKeyClear?.())}>Clear</button>
                </div>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveOpenaiKey(() => api.openaiKeyConfigure?.(oKey)); }}>
                <div className="settings-card-head"><h4>OpenAI (Codex engine and workers)</h4><p>Optional. With no key, Codex uses its own login (codex login). A saved key is given to Codex as CODEX_API_KEY, billed per token to your OpenAI API account, and applies the next time Cortex or a Codex job starts. Your codex login is not changed.</p></div>
                <label className="settings-field"><span>OpenAI API key</span><input type="password" value={oKey} onChange={(e) => setOKey(e.target.value)} autoComplete="off" placeholder="sk-..." /></label>
                <p className="settings-status" aria-live="polite">{openaiKey?.configured ? `Saved · ••••${openaiKey.last4 ?? ""} · checked with OpenAI` : "No key · using Codex login"}</p>
                <label className="settings-check"><input type="checkbox" checked={!!openaiKey?.workers} disabled={busy || !openaiKey?.configured} onChange={(e) => { const on = e.target.checked; void saveOpenaiKey(() => api.openaiKeyWorkers?.(on)); }} /><span>Also use it for Codex worker jobs</span></label>
                <div className="settings-actions">
                  <SaveButton type="submit" ariaLabel="Save OpenAI key" dirty={!!oKey} busy={busy} invalid={!oKey} hint="Enter a key">Check and save</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear OpenAI key" disabled={busy || !openaiKey?.configured} onClick={() => void saveOpenaiKey(() => api.openaiKeyClear?.())}>Clear</button>
                </div>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveGemini(() => api.geminiConfigure(gKey)); }}>
                <div className="settings-card-head"><h4>Gemini images</h4><p>Generate images through Gemini when a job asks for one.</p></div>
                <label className="settings-field"><span>Gemini API key</span><input type="password" value={gKey} onChange={(e) => setGKey(e.target.value)} autoComplete="off" /></label>
                <p className="settings-status" aria-live="polite">{gem?.configured ? "Key saved" : "No key"} · Images today: {gem ? `${gem.used} / ${gem.cap}` : "-"}</p>
                <div className="settings-actions">
                  <SaveButton type="submit" ariaLabel="Save Gemini key" dirty={!!gKey} busy={busy} invalid={!gKey} hint="Enter a key">Save</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Gemini key" disabled={busy} onClick={() => void saveGemini(() => api.geminiClear())}>Clear</button>
                </div>
              </form>
              <AddAiCard api={api} />
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveGroq(() => api.groqConfigure?.(groqKey)); }}>
                <div className="settings-card-head"><h4>Groq</h4><p>Summarise long reports and refresh rate-limit readings.</p></div>
                <label className="settings-field"><span>Groq API key</span><input ref={groqKeyRef} type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} autoComplete="off" /></label>
                <p className={`settings-status${groq?.authFailed ? " settings-status-error" : ""}`} aria-live="polite">{groq?.authFailed ? (groq.reason || "auth failed: replace key") : groq?.configured ? `Saved · ••••${groq.last4 || "••••"}${groq.source === "env" ? " · env" : ""}` : "No key — set GROQ_API_KEY or save one here"}</p>
                <label className="settings-check"><input type="checkbox" checked={groq?.enabled !== false} disabled={busy || !groq?.configured} onChange={(e) => void saveGroqSummary(e.target.checked)} /><span>Summarise long job reports with gpt-oss-20b</span></label>
                <label className="settings-check"><input type="checkbox" checked={groq?.usageProbe !== false} disabled={busy || !groq?.configured} onChange={(e) => void saveGroqProbe(e.target.checked)} /><span>Refresh Groq usage every 30 minutes (one-token request)</span></label>
                <div className="settings-actions">
                  {groq?.configured && <button type="button" className="settings-btn secondary" aria-label="Replace Groq key" onClick={() => groqKeyRef.current?.focus()}>Replace</button>}
                  <SaveButton type="submit" ariaLabel="Save Groq key" dirty={groqDirty} busy={busy} invalid={!groqKey} hint="Enter a key">Save key</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Groq key" disabled={busy} onClick={() => void saveGroq(() => api.groqClear?.())}>Clear key</button>
                </div>
                <p className="settings-note">The key is encrypted with OS storage, never written to the project or logs.</p>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveApiWorkerKey("zai", () => api.apiWorkerConfigure?.("zai", apiKeys.zai ?? "")); }}>
                <div className="settings-card-head"><h4>Z.AI</h4><p>Free read-only long-context review and summaries. Runs one job at a time.</p></div>
                <label className="settings-field"><span>Z.AI API key</span><input ref={zaiKeyRef} type="password" value={apiKeys.zai ?? ""} onChange={(e) => setApiKeys((prev) => ({ ...prev, zai: e.target.value }))} autoComplete="off" /></label>
                <p className={`settings-status${zai?.authFailed ? " settings-status-error" : ""}`} aria-live="polite">{zai?.authFailed ? (zai.reason || "auth failed: replace key") : zai?.configured ? `Saved · ••••${zai.last4 || "••••"}${zai.source === "env" ? " · env" : ""}` : "No key — set ZAI_API_KEY or save one here"}</p>
                <div className="settings-actions">
                  {zai?.configured && <button type="button" className="settings-btn secondary" aria-label="Replace Z.AI key" onClick={() => zaiKeyRef.current?.focus()}>Replace</button>}
                  <SaveButton type="submit" ariaLabel="Save Z.AI key" dirty={zaiDirty} busy={busy} invalid={!zaiDirty} hint="Enter a key">Save key</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Z.AI key" disabled={busy} onClick={() => void saveApiWorkerKey("zai", () => api.apiWorkerClear?.("zai"))}>Clear key</button>
                </div>
                <p className="settings-note">The key is encrypted with OS storage, never written to the project or logs.</p>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveApiWorkerKey("alibaba", () => api.apiWorkerConfigure?.("alibaba", apiKeys.alibaba ?? "")); }}>
                <div className="settings-card-head"><h4>Alibaba Qwen</h4><p>Optional free-quota read-only worker. Off by default.</p></div>
                <label className="settings-check"><input type="checkbox" aria-label="Enable Alibaba Qwen" checked={!!alibaba?.enabled} disabled={busy || !alibaba} onChange={(e) => void toggleApiWorker("alibaba", e.target.checked)} /><span>Enable Alibaba Qwen as a worker</span></label>
                {alibaba?.enabled && <p className="settings-note settings-note-warn">Enable Free Quota Only in the Model Studio console first.</p>}
                <label className="settings-field"><span>Alibaba API key</span><input ref={alibabaKeyRef} type="password" value={apiKeys.alibaba ?? ""} onChange={(e) => setApiKeys((prev) => ({ ...prev, alibaba: e.target.value }))} autoComplete="off" /></label>
                <p className={`settings-status${alibaba?.authFailed ? " settings-status-error" : ""}`} aria-live="polite">{alibaba?.authFailed ? (alibaba.reason || "auth failed: replace key") : alibaba?.configured ? `Saved · ••••${alibaba.last4 || "••••"}${alibaba.source === "env" ? " · env" : ""}` : "No key — set DASHSCOPE_API_KEY or save one here"}</p>
                <div className="settings-actions">
                  {alibaba?.configured && <button type="button" className="settings-btn secondary" aria-label="Replace Alibaba key" onClick={() => alibabaKeyRef.current?.focus()}>Replace</button>}
                  <SaveButton type="submit" ariaLabel="Save Alibaba key" dirty={alibabaDirty} busy={busy} invalid={!alibabaDirty} hint="Enter a key">Save key</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Alibaba key" disabled={busy} onClick={() => void saveApiWorkerKey("alibaba", () => api.apiWorkerClear?.("alibaba"))}>Clear key</button>
                </div>
                <p className="settings-note">The key and the on/off choice are stored on this PC only.</p>
              </form>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void run(() => api.llmConfigure({ url: llmUrl.trim() }), setLlmStat); }}>
                <div className="settings-card-head"><h4>Local LLM</h4><p>llama.cpp server used as a local, private fallback.</p></div>
                <label className="settings-field"><span>Server URL</span><input value={llmUrl} onChange={(e) => setLlmUrl(e.target.value)} autoComplete="off" spellCheck={false} /></label>
                <p className="settings-status" aria-live="polite">Status: {llmStat || "off"}</p>
                <div className="settings-actions">
                  <SaveButton type="submit" ariaLabel="Save Local LLM" dirty={llmDirty} busy={busy} invalid={!llmUrl.trim()} hint="Enter a server URL">Save</SaveButton>
                  <button type="button" className="settings-btn danger" aria-label="Clear Local LLM" disabled={busy} onClick={() => { setLlmUrl(DEFAULT_LLM); void run(() => api.llmClear(), setLlmStat, false, () => { setLlmUrl(DEFAULT_LLM); setLlmSavedUrl(DEFAULT_LLM); }); }}>Reset</button>
                </div>
              </form>
            </section>

            <section className="settings-section" id="settings-editors" aria-labelledby="settings-editors-title">
              <div className="settings-section-head">
                <span className="settings-index">04</span>
                <div><h3 id="settings-editors-title">Editors</h3><p>Cortex can open and close Unreal Editor and Blender around editor jobs.</p></div>
              </div>
              <EditorsSettings api={api} />
            </section>

            <section className="settings-section" id="settings-remote" aria-labelledby="settings-remote-title">
              <div className="settings-section-head">
                <span className="settings-index">05</span>
                <div><h3 id="settings-remote-title">Remote access</h3><p>Give Home Assistant the JARVIS voice and Cortex tools, talk to Cortex from your phone, or let a locked-down Home Assistant helper send it commands.</p></div>
              </div>
              <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void saveRemote(); }}>
                <label className="settings-check"><input type="checkbox" checked={remoteOn} onChange={(e) => setRemoteOn(e.target.checked)} /><span>Allow Home Assistant to command Cortex</span></label>
                <label className="settings-field"><span>Command entity</span><input value={remoteEntity} onChange={(e) => setRemoteEntity(e.target.value)} autoComplete="off" spellCheck={false} /></label>
                <p className="settings-note settings-note-warn">Anyone who can edit this Home Assistant helper can make Cortex edit files and run tools on this PC. Keep it off unless your Home Assistant is locked down. Remote commands use the selected Claude/Sonnet engine; on Codex, Copilot or Freebuff they are paused.</p>
                <div className="settings-actions"><SaveButton type="submit" ariaLabel="Save remote commands" dirty={remoteDirty} busy={busy} invalid={!/^input_text\.[a-z0-9_]+$/.test(remoteEntity.trim())} hint="Enter an input_text entity">Save</SaveButton></div>
              </form>
              <HaServicesSettings api={api} />
              <PhoneSettings api={api} />
            </section>

            {onDisplay && (
              <section className="settings-section" id="settings-display" aria-labelledby="settings-display-title">
                <div className="settings-section-head">
              <span className="settings-index">06</span>
                  <div><h3 id="settings-display-title">Display</h3><p>Choose the screen for the separate read-only wall window and which quota readings stay in the header.</p></div>
                </div>
                <div className="settings-card">
                  <div className="settings-card-head"><h4>Pinned gauges</h4><p>Pinned readings lead the top bar. The bar stays one row and shrinks each gauge to 44 px before moving the remainder behind +N.</p></div>
                  <div className="settings-gauge-grid">
                    {gaugeOptions().map((g) => <label key={g.id} className="settings-check"><input type="checkbox" checked={pinnedGauges.includes(g.id)} onChange={() => toggleGauge(g.id)} /><span>{g.label}</span></label>)}
                  </div>
                  <p className="settings-note">The default set is Claude 5h, Claude week, Freebuff, Antigravity, Codex and Groq.</p>
                </div>
                <div className="settings-card">
                  {displays.length > 0 && <label className="settings-field"><span>Wall display</span>
                    <select aria-label="Wall display" title="The wall opens fullscreen on this display when more than one is connected." value={displayId} onChange={(e) => onDisplay?.(e.target.value)}>
                      <option value="">Automatic (non-primary when available)</option>
                      {displays.map((d) => <option key={d.id} value={d.id}>{d.label}{d.primary ? " (primary)" : ""} · {d.width}×{d.height} · {Math.round((d.scaleFactor ?? 1) * 100)}%</option>)}
                    </select>
                  </label>}
                  <p className="settings-note">The selection is stored by the main process and re-resolved on every open. With one display, the wall opens as a normal windowed preview.</p>
                  <div className="settings-wall-row">
                    <label className="settings-field"><span>Wall text scale · {Math.round(wallScale * 100)}%</span>
                      <input aria-label="Wall text scale" type="range" min={0.85} max={1.5} step={0.05} value={wallScale} onChange={(e) => onWallScale?.(Number(e.target.value))} />
                    </label>
                    <button type="button" className="settings-btn secondary" onClick={onOpenWall} disabled={!onOpenWall}>Open wall display</button>
                  </div>
                  <div className="settings-wall-preview" aria-label="Wall text scale preview" style={{ fontSize: `calc(16px * ${wallScale})` }}>
                    <span>WALL PREVIEW</span><strong>Active jobs · 2</strong><small>CPU 38% · RAM 14.2/32 GB</small>
                  </div>
                  <p className="settings-note">{wallStatus?.open ? `Wall is open${wallStatus.displayLabel ? ` on ${wallStatus.displayLabel}` : ""}.` : "Wall is closed. The desktop and its terminal stay interactive."}</p>
                </div>
              </section>
            )}

            <section className="settings-section" id="settings-about" aria-labelledby="settings-about-title">
              <div className="settings-section-head">
                <span className="settings-index">{onDisplay ? "07" : "06"}</span>
                <div><h3 id="settings-about-title">About</h3><p>The running build and the folders it uses.</p></div>
              </div>
              <div className="settings-card">
                <dl className="settings-about">
                  <dt>Version</dt><dd>{about ? about.version : "Unavailable"}</dd>
                  <dt>Run mode</dt><dd>{about ? (about.packaged ? "Packaged install" : "Development run") : "Unavailable"}</dd>
                  <dt>Data folder</dt><dd><code>{about?.dataDir || "Unavailable"}</code></dd>
                  <dt>Project folder</dt><dd><code>{about?.projectPath || "No project loaded"}</code></dd>
                </dl>
              </div>
            </section>
          </div>
        </div>
        <footer className="settings-foot">
          <span><strong>Changes save per section.</strong> Provider keys stay in OS secure storage.</span>
          <button type="button" className="settings-btn secondary" onClick={onClose}>Close</button>
        </footer>
      </div>
    </div>
  );
}

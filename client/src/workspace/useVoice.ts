import { useCallback, useEffect, useRef, useState } from "react";
import type { OverlayApi } from "./api";
import { jarvisPhrase, routeVoice } from "./voiceFx";

export type VoicePhase = "idle" | "listening" | "transcribing" | "speaking";
const MAX_MS = 30_000;
/** One side-chat exchange: a question and Cortex's spoken answer (or why there is none). */
export type AskTurn = { id: number; q: string; a?: string; error?: string };
export type PackEvent = "session.start" | "task.acknowledge" | "task.complete" | "task.error" | "input.required" | "resource.limit";

/** Which sound-pack event a Cortex notice is. */
export function noticeEvent(kind: string, message: string): PackEvent {
  if (/\b(limit|quota|out of (hours|credit)|rate.?limited)\b/i.test(message)) return "resource.limit";
  if (kind === "paused" || /^Decision D-\d+/.test(message) || /\bwaits? on (you|your)\b/i.test(message)) return "input.required";
  if (kind === "error" || (/\b(failed|error)\b/i.test(message) && kind !== "done")) return "task.error";
  return "task.complete";
}

/** Runs speech jobs one after another; clear() drops the ones still waiting. */
export function speechQueue() {
  let tail: Promise<void> = Promise.resolve();
  let gen = 0;
  return {
    /** job gets alive(): false once clear() ran, so a job part-way through can stop. */
    push(job: (alive: () => boolean) => Promise<void>): Promise<void> {
      const g = gen;
      const alive = () => g === gen;
      tail = tail.then(() => (alive() ? job(alive) : undefined)).catch(() => {});
      return tail;
    },
    clear() { gen++; },
  };
}

/** A British male system voice when one is installed (e.g. Microsoft George), else any en-GB, else the default. */
export function pickVoice(voices: SpeechSynthesisVoice[], wanted: string): SpeechSynthesisVoice | null {
  return voices.find((v) => v.name === wanted)
    ?? voices.find((v) => v.lang === "en-GB" && /george|ryan|thomas|alfie|male/i.test(v.name))
    ?? voices.find((v) => v.lang === "en-GB")
    ?? voices.find((v) => v.lang.startsWith("en") && /david|mark|guy|male/i.test(v.name))
    ?? null;
}

/**
 * Push-to-talk (Ctrl+Space or the mic button: press to start, press again to send) and spoken
 * Cortex messages. Esc stops speech. The app turns the audio into text and hands it to Cortex.
 * Ask mode (Ctrl+Shift+Space, or typing in Ask Cortex) is a side chat instead: a read-only spoken
 * answer about live state, and the Cortex CLI never sees the question.
 */
export function useVoice(api: OverlayApi, onNote: (text: string) => void) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stopTimer = useRef<number | null>(null);
  const [chat, setChat] = useState<AskTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const askSeq = useRef(0);
  const cfg = useRef<{ speak: boolean; voiceName: string; neural: boolean; neuralVoice: string; jarvis: boolean }>({ speak: true, voiceName: "", neural: false, neuralVoice: "bm_george", jarvis: true });
  const note = useRef(onNote);
  note.current = onNote;

  const report = useCallback((p: VoicePhase) => { setPhase(p); void api.voiceState?.(p === "listening" || p === "speaking" ? p : null); }, [api]);
  const refresh = useCallback(async () => {
    try { const v = await api.voiceGet?.(); if (v && !("error" in v)) cfg.current = { speak: v.speak, voiceName: v.voiceName, neural: !!v.neural, neuralVoice: v.neuralVoice || "bm_george", jarvis: v.jarvis !== false }; } catch { /* defaults */ }
  }, [api]);
  useEffect(() => { void refresh(); }, [refresh]);

  const stopSpeaking = useCallback(() => {
    queue.current.clear();
    if (clipAudio.current) { clipAudio.current.pause(); clipAudio.current = null; report("idle"); }
    if (neuralAudio.current) { neuralAudio.current.pause(); neuralAudio.current = null; report("idle"); }
    if (typeof speechSynthesis !== "undefined" && speechSynthesis.speaking) { speechSynthesis.cancel(); report("idle"); }
  }, [report]);

  const neuralAudio = useRef<HTMLAudioElement | null>(null);
  const clipAudio = useRef<HTMLAudioElement | null>(null);
  // One voice at a time: every clip and read-out waits for the one before it to finish.
  const queue = useRef(speechQueue());

  const systemSpeak = useCallback((text: string) => new Promise<void>((done) => {
    if (typeof speechSynthesis === "undefined") { done(); return; }
    const u = new SpeechSynthesisUtterance(text.replace(/[`*_#]/g, "").slice(0, 600));
    const v = pickVoice(speechSynthesis.getVoices(), cfg.current.voiceName);
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-GB";
    u.rate = 1.02;
    u.onstart = () => report("speaking");
    u.onend = () => { report("idle"); done(); };
    u.onerror = () => { report("idle"); done(); };
    speechSynthesis.speak(u);
  }), [report]);

  /** Plays one clip; resolves when it ends, fails, or is stopped. */
  const play = useCallback((slot: { current: HTMLAudioElement | null }, url: string, fx: boolean) => new Promise<void>((done) => {
    const a = new Audio(url);
    slot.current = a;
    routeVoice(a, fx);
    report("speaking");
    const end = () => { if (slot.current === a) slot.current = null; report("idle"); done(); };
    a.onended = end;
    a.onerror = end;
    a.onpause = end; // Esc / a new recording pauses it
    void a.play().catch(end);
  }), [report]);

  // The neural British voice (Kokoro) when installed and chosen; the Windows voice if it fails.
  const say = useCallback(async (raw: string, kind: string, alive: () => boolean) => {
    if (!cfg.current.speak || !raw.trim()) return;
    const text = cfg.current.jarvis ? jarvisPhrase(raw, kind) : raw;
    if (!cfg.current.neural || !api.neuralSpeak) return systemSpeak(text);
    let url: string | undefined;
    try { url = (await api.neuralSpeak(text.replace(/[`*_#]/g, "").slice(0, 600), cfg.current.neuralVoice))?.url; } catch { /* fall back */ }
    if (!alive()) return; // stopped while Kokoro was rendering
    return url ? play(neuralAudio, url, cfg.current.jarvis) : systemSpeak(text);
  }, [api, play, systemSpeak]);

  const speak = useCallback((raw: string, kind = "") => { void queue.current.push((alive) => say(raw, kind, alive)); }, [say]);

  // One voice per notice: the message read out when there is one, else a sound-pack clip (if a pack
  // is set). A clip before the read-out put two different voices back to back (26 Nov).
  const announce = useCallback((event: PackEvent, text?: string, kind = "") => queue.current.push(async (alive) => {
    if (text && text.trim() && cfg.current.speak) { await say(text, kind, alive); return; }
    let url: string | null = null;
    try { url = (await api.voiceClip?.(event)) ?? null; } catch { /* no pack */ }
    if (url && alive()) await play(clipAudio, url, false); // the pack is already voiced: only the level for the visuals
    if (text && alive()) await say(text, kind, alive);
  }), [api, play, say]);

  const ask = useCallback(async (input: string | { audio: ArrayBuffer; mime: string }) => {
    if (!api.assistantAsk) { note.current("Ask Cortex needs a newer app build"); return; }
    if (typeof input === "string" && !input.trim()) return;
    const id = ++askSeq.current;
    setChat((p) => [...p, { id, q: typeof input === "string" ? input.trim() : "…" }].slice(-12));
    setAsking(true);
    let r: { question?: string; reply?: string; error?: string } | null = null;
    try { r = await api.assistantAsk(input); } catch { r = { error: "the side chat failed" }; }
    setAsking(false);
    setChat((p) => p.map((t) => (t.id === id ? { id, q: r?.question || t.q, a: r?.reply, error: r?.reply ? undefined : r?.error || "no answer" } : t)));
    if (r?.reply) speak(r.reply);
  }, [api, speak]);

  const stop = useCallback(() => {
    if (stopTimer.current) { clearTimeout(stopTimer.current); stopTimer.current = null; }
    if (rec.current && rec.current.state === "recording") rec.current.stop();
  }, []);

  const mode = useRef<"tell" | "ask">("tell");
  const start = useCallback(async (m: "tell" | "ask") => {
    if (!api.voiceTranscribe || !navigator.mediaDevices?.getUserMedia) { note.current("Voice needs the microphone; this build cannot reach it"); return; }
    stopSpeaking();
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { note.current("Microphone refused or not found"); return; }
    const mr = new MediaRecorder(stream, MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? { mimeType: "audio/webm;codecs=opus" } : undefined);
    chunks.current = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      rec.current = null;
      const blob = new Blob(chunks.current, { type: "audio/webm" });
      if (blob.size < 2000) { report("idle"); return; }
      if (mode.current === "ask") { report("idle"); await ask({ audio: await blob.arrayBuffer(), mime: "audio/webm" }); return; }
      report("transcribing");
      try {
        const r = await api.voiceTranscribe!(await blob.arrayBuffer(), "audio/webm");
        note.current(r?.text ? `You said: ${r.text}${r.error ? ` (${r.error})` : ""}` : `Voice: ${r?.error ?? "no answer"}`);
        if (r?.sent) void announceRef.current("task.acknowledge");
      } catch { note.current("Voice: the speech service failed"); }
      report("idle");
    };
    rec.current = mr;
    mode.current = m;
    mr.start();
    report("listening");
    stopTimer.current = window.setTimeout(stop, MAX_MS);
  }, [api, ask, report, stop, stopSpeaking]);

  const announceRef = useRef(announce);
  announceRef.current = announce;
  const toggle = useCallback(() => { if (rec.current) stop(); else void start("tell"); }, [start, stop]);
  const toggleAsk = useCallback(() => { if (rec.current) stop(); else void start("ask"); }, [start, stop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.code === "Space") { e.preventDefault(); if (e.shiftKey) toggleAsk(); else toggle(); }
      else if (e.key === "Escape") stopSpeaking();
    };
    window.addEventListener("keydown", onKey);
    const off = api.on("voice:toggle", () => toggle());
    return () => { window.removeEventListener("keydown", onKey); off(); };
  }, [api, toggle, toggleAsk, stopSpeaking]);

  return { phase, toggle, toggleAsk, listeningFor: rec.current ? mode.current : null, speak, announce, stopSpeaking, refresh, chat, asking, ask };
}

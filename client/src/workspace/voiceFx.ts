// Audio for Cortex's voice: an optional JARVIS-style polish (a clean, slightly processed AI timbre made
// from EQ, a faint doubled layer and gentle compression; not a copy of any actor's voice) and a live level
// that drives the visuals through the --voice-level CSS variable (Brain core, mic button, orb glow).
let ctx: AudioContext | null = null;
const rootStyle = () => (typeof document !== "undefined" ? document.documentElement.style : null);

function context(): AudioContext | null {
  if (ctx) return ctx;
  const C = (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!C) return null;
  try { ctx = new C(); } catch { ctx = null; }
  return ctx;
}

/** EQ, doubling and compression in one chain: input -> output. */
export function jarvisChain(c: BaseAudioContext): { input: AudioNode; output: AudioNode } {
  const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 110;
  const body = c.createBiquadFilter(); body.type = "peaking"; body.frequency.value = 220; body.gain.value = 2; body.Q.value = 0.9;
  const presence = c.createBiquadFilter(); presence.type = "peaking"; presence.frequency.value = 3200; presence.gain.value = 3.5; presence.Q.value = 1.1;
  const air = c.createBiquadFilter(); air.type = "highshelf"; air.frequency.value = 9000; air.gain.value = 2.5;
  // A faint second voice 14 ms behind with a slow pitch wobble gives the synthetic "speaker system" sheen.
  const delay = c.createDelay(0.05); delay.delayTime.value = 0.014;
  const lfo = c.createOscillator(); lfo.frequency.value = 0.6;
  const depth = c.createGain(); depth.gain.value = 0.0015;
  lfo.connect(depth); depth.connect(delay.delayTime); lfo.start();
  const wet = c.createGain(); wet.gain.value = 0.22;
  const comp = c.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.2;
  hp.connect(body); body.connect(presence); presence.connect(air);
  air.connect(comp);
  air.connect(delay); delay.connect(wet); wet.connect(comp);
  return { input: hp, output: comp };
}

/** Plays an audio element through the polish (when fx) and an analyser that animates --voice-level. */
export function routeVoice(audio: HTMLAudioElement, fx: boolean): () => void {
  const c = context();
  const style = rootStyle();
  if (!c) return () => {};
  if (c.state === "suspended") void c.resume().catch(() => {});
  let src: MediaElementAudioSourceNode;
  try { src = c.createMediaElementSource(audio); } catch { return () => {}; }
  const analyser = c.createAnalyser(); analyser.fftSize = 512;
  if (fx) { const chain = jarvisChain(c); src.connect(chain.input); chain.output.connect(analyser); } else src.connect(analyser);
  analyser.connect(c.destination);
  const data = new Uint8Array(analyser.fftSize);
  let raf = 0; let smooth = 0;
  const tick = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i]! - 128) / 128; sum += v * v; }
    smooth = smooth * 0.7 + Math.min(1, Math.sqrt(sum / data.length) * 3.2) * 0.3;
    style?.setProperty("--voice-level", smooth.toFixed(3));
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const stop = () => { cancelAnimationFrame(raf); style?.setProperty("--voice-level", "0"); try { analyser.disconnect(); src.disconnect(); } catch { /* gone */ } };
  audio.addEventListener("ended", stop, { once: true });
  audio.addEventListener("pause", stop, { once: true });
  audio.addEventListener("error", stop, { once: true });
  return stop;
}

/** JARVIS-style phrasing for spoken notices: a measured "Sir," before a status line (never inside quotes or code). */
export function jarvisPhrase(text: string, kind: string): string {
  const t = text.replace(/[`*_#]/g, "").replace(/\s+/g, " ").trim();
  if (!t || /^sir\b/i.test(t)) return t;
  if (kind === "paused" || /^Decision D-\d+/.test(t)) return `Sir, ${t.replace(/^Decision (D-\d+):\s*/, "a decision for you, $1. ")}`;
  if (kind === "done") return `Sir, ${t.charAt(0).toLowerCase()}${t.slice(1)}`;
  return t;
}

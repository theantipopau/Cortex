import { useEffect, useState } from "react";
import type { HaServices, OverlayApi } from "./api";

/** Settings, Remote access: Cortex as Home Assistant's voice (Wyoming) and as read-only tools for HA's AI. */
export function HaServicesSettings({ api }: { api: OverlayApi }) {
  const [s, setS] = useState<HaServices | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api.haServicesGet?.().then((r) => { if (live && r && "voice" in r) setS(r); });
    return () => { live = false; };
  }, [api]);

  if (!api.haServicesGet) return null;
  const take = (r: HaServices | { error: string } | null | undefined) => { if (!r) return; if ("voice" in r) { setS(r); setErr(null); } else setErr(r.error); };
  const errors = [err, s?.voice.error, s?.tools.error].filter(Boolean) as string[];

  return (
    <div className="settings-card">
      <label className="settings-check">
        <input type="checkbox" checked={!!s?.voice.enabled} onChange={(e) => void api.haServicesSet?.({ voice: e.target.checked }).then(take)} />
        <span>JARVIS voice for Home Assistant (speech-to-text and the Kokoro voice with the JARVIS effect)</span>
      </label>
      {s?.voice.running && (
        <p className="settings-note">
          In Home Assistant: Settings, Devices &amp; services, Add integration, <strong>Wyoming Protocol</strong>. Host {s.voice.host}, port {s.voice.port}.
          Then in Settings, Voice assistants, pick Cortex for speech-to-text and text-to-speech. Needs the neural voice installed (Voice, above); the JARVIS effect follows its JARVIS style switch.
        </p>
      )}
      <label className="settings-check">
        <input type="checkbox" checked={!!s?.tools.enabled} onChange={(e) => void api.haServicesSet?.({ tools: e.target.checked }).then(take)} />
        <span>Cortex tools for Home Assistant&apos;s AI (read-only status and job results)</span>
      </label>
      {s?.tools.running && s.tools.url && (
        <>
          <label className="settings-field"><span>Cortex tools URL</span><input aria-label="Cortex tools URL" value={s.tools.url} readOnly spellCheck={false} onFocus={(e) => e.target.select()} /></label>
          <p className="settings-note">
            In Home Assistant: Add integration, <strong>Model Context Protocol Client</strong>, paste this URL. Then open your AI agent&apos;s settings and tick Cortex under AI tools.
            The URL is a secret; only your Home Assistant machine can use it.
          </p>
          <div className="settings-actions">
            <button type="button" className="settings-btn secondary" onClick={() => void navigator.clipboard?.writeText(s.tools.url ?? "")}>Copy</button>
            <button type="button" className="settings-btn danger" onClick={() => void api.haToolsNewUrl?.().then(take)}>New URL</button>
          </div>
        </>
      )}
      {errors.map((m) => <p key={m} className="settings-note settings-note-warn" role="alert">{m}</p>)}
    </div>
  );
}

import { useEffect, useState } from "react";
import type { OverlayApi, PhoneInfo, TailscaleCheck } from "./api";

/** Settings, Remote access: the phone link. Talk to Cortex from the phone and hear the JARVIS voice. */
export function PhoneSettings({ api }: { api: OverlayApi }) {
  const [info, setInfo] = useState<PhoneInfo | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState<string | null>(null);
  const [ts, setTs] = useState<TailscaleCheck | null>(null);

  useEffect(() => {
    let live = true;
    void api.phoneGet?.().then((r) => { if (live && r && !("error" in r && !("enabled" in r))) setInfo(r as PhoneInfo); });
    return () => { live = false; };
  }, [api]);

  if (!api.phoneGet) return null;
  const take = (r: PhoneInfo | { error: string } | null | undefined) => {
    if (!r) return;
    if ("enabled" in r) { setInfo(r); setErr(null); } else setErr(r.error);
  };
  const shown = err || info?.error || null;

  return (
    <div className="settings-card">
      <label className="settings-check">
        <input type="checkbox" checked={!!info?.enabled} onChange={(e) => { setCode(null); void api.phoneSet?.({ enabled: e.target.checked }).then(take); }} />
        <span>Phone link: talk to Cortex from your phone</span>
      </label>
      <p className="settings-note">
        Your phone asks about Cortex, its workers, this PC and Home Assistant, and hears the answer in the JARVIS voice (turn on the neural voice in Voice). It is read-only: nothing on the PC changes.
        Speech goes to your speech service (Groq) to become text.
      </p>
      {info?.enabled && (
        <>
          <p className="settings-note">
            Cortex listens on this PC only (127.0.0.1:{info.port}). To reach it from your phone, install Tailscale on the PC and the phone, then run once on the PC:{" "}
            <code>tailscale serve --bg {info.port}</code>. Open the https:// address it prints on your phone and add it to the home screen.
          </p>
          {api.phoneTailscale && (
            <div className="settings-actions">
              <button type="button" className="settings-btn secondary" onClick={() => void api.phoneTailscale?.().then((r) => { if (r && "installed" in r) { setTs(r); setErr(null); } else if (r) setErr(r.error); })}>Check setup</button>
            </div>
          )}
          {ts && (
            <p className="settings-status" aria-live="polite">
              {!ts.installed && <>Tailscale is not installed on this PC. Install it from <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a> on the PC and the phone, sign in on both, then run the command above.</>}
              {ts.installed && ts.error && <>{ts.error}. Open Tailscale and sign in, then check again.</>}
              {ts.installed && !ts.error && !ts.serving && <>Tailscale is installed but not serving port {info.port}: run the command above, then check again.</>}
              {ts.serving && ts.url && <>Ready. Open this on your phone: <a href={ts.url} target="_blank" rel="noreferrer">{ts.url}</a></>}
            </p>
          )}
          <div className="settings-actions">
            <button type="button" className="settings-btn" disabled={!info.running} onClick={() => void api.phoneCode?.().then((r) => { if (r && "code" in r) { setCode(r.code); setErr(null); } else if (r) setErr(r.error); })}>Pair a phone</button>
          </div>
          {code && <p className="settings-status" aria-live="polite">Type this code on the phone within 10 minutes: <strong>{code}</strong></p>}
          {info.devices.length > 0 && (
            <ul className="settings-list">
              {info.devices.map((d) => (
                <li key={d.id}>
                  <span>{d.name} <span className="settings-note">{d.push ? "· alerts on" : "· alerts off"}</span></span>
                  <button type="button" className="settings-btn danger" aria-label={`Remove ${d.name}`} onClick={() => void api.phoneRevoke?.(d.id).then(take)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
          {api.phoneTestAlert && (
            <div className="settings-actions">
              <button type="button" className="settings-btn" onClick={() => void api.phoneTestAlert?.().then((r) => { if (r && "sent" in r) { setSentNote(`Test alert sent to ${r.sent} phone${r.sent === 1 ? "" : "s"}.`); setErr(null); } else if (r) { setSentNote(null); setErr(r.error); } })}>Send a test alert</button>
            </div>
          )}
          {sentNote && <p className="settings-status" aria-live="polite">{sentNote}</p>}
          <p className="settings-note">
            Alerts on an iPhone: open the https:// address in Safari, tap Share, then <strong>Add to Home Screen</strong>. Open Cortex from the Home Screen, pair, and tap <strong>Turn on alerts</strong>.
            Alerts show only a short title; details stay on this PC. Home Assistant decision alerts stop while a phone has alerts on.
          </p>
        </>
      )}
      {shown && <p className="settings-note settings-note-warn" role="alert">{shown}</p>}
    </div>
  );
}

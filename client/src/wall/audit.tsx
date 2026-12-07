import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/sora/latin-400.css";
import "@fontsource/sora/latin-600.css";
import "@fontsource/sora/latin-700.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-600.css";
import "../workspace/typography.css";
import "../brand.css";
import { WallDisplay } from "./WallDisplay";
import { attention, denseJobs, NOW, telemetry, wallState, wallTasks } from "./__tests__/fixtures";

const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "idle";
const scale = Math.max(0.85, Math.min(1.5, Number(params.get("scale") ?? 1)));
if (params.get("noanim") === "1") {
  const style = document.createElement("style");
  style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; }";
  document.head.appendChild(style);
}
const none = attention({ counts: { active: 0, acknowledged: 0, resolved: 0 }, items: [] });
const five = attention({
  counts: { active: 5, acknowledged: 0, resolved: 0 },
  items: Array.from({ length: 5 }, (_, i) => ({
    id: `a${i}`, kind: "worker" as const, category: "connectivity", severity: i === 0 ? "critical" as const : "degraded" as const,
    title: i === 0 ? "Unreal editor is offline" : `Provider condition ${i}`,
    detail: i === 0 ? "The worker can still run shell jobs. Reopen the editor to restore the connector." : "Recorded detail from the shared Attention projection.",
    sourceId: i % 2 ? "codex" : "freebuff", detectedAt: NOW - i * 60_000, updatedAt: NOW - i * 60_000,
  })),
});
const plan = "# Wall display\n- [x] Add the wall lifecycle\n- [x] Reuse the shared projection\n- [ ] Verify 1080 and 4K layouts\n- [ ] Capture the two-display check\n";
const states = {
  idle: wallState({ telemetry, plan: null, jobs: [], delegates: [], attention: none }),
  tasks: wallState({ telemetry, plan, jobs: [], delegates: [], attention: none, tasks: wallTasks() }),
  dense: wallState({
    telemetry, plan, jobs: denseJobs, attention: five, delegates: [
      { id: "d1", at: NOW - 30_000, worker: "codex", mode: "edit", model: "gpt-5.6-terra", requestedPowers: ["unreal"], grantedPowers: [], files: [], reason: "Connector offline", accepted: false, rejectionReason: "Unreal editor is offline.", jobId: null },
    ],
    run: { goal: "Verify the wall display", startedAt: NOW - 600_000, deadline: NOW + 1_200_000, remainingMs: 1_200_000 },
  }),
  exhausted: wallState({
    telemetry, plan, jobs: [], delegates: [], attention: none,
    snaps: { ...wallState().snaps, "codex-usage": { source: "codex-usage", health: "ok", at: NOW, data: { windows: [{ label: "Codex · week", percentUsed: 100 }] } } },
  }),
  missing: wallState({ telemetry: null, plan: null, jobs: [], delegates: [], attention: none }),
};

createRoot(document.getElementById("root")!).render(
  <StrictMode><WallDisplay state={states[state as keyof typeof states] ?? states.idle} now={NOW} textScale={scale} /></StrictMode>,
);

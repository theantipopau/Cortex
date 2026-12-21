import { formatModelName } from "../../lib/format";

// Until a Claude job has answered only its tier is known; after that the job carries the exact model (modelActive).
export const WORKER_MODEL: Record<string, string> = { "claude-haiku": "Haiku", "claude-sonnet": "Sonnet", "app-shell": "App command" };

/** Copilot reports raw ids ("claude-haiku-5.5", "gpt-6-luna"); other workers send display names already. */
export const modelName = (m: string): string => (/^[a-z0-9.\-/]+$/.test(m) ? (formatModelName(m) ?? m).replace(/^Claude /, "") : m);

/** The job's recorded model (display name), else the one that answered, else the worker's tier, else null. */
export const jobModel = (j: { worker: string; model?: string | null; modelActive?: string | null }): string | null => (j.model || j.modelActive ? modelName((j.model || j.modelActive)!) : WORKER_MODEL[j.worker] || null);

import { formatModelName } from "../../lib/format";

// Claude workers run one fixed model and report none, so name it here.
export const WORKER_MODEL: Record<string, string> = { "claude-haiku": "Haiku 5.5", "claude-sonnet": "Sonnet 5.5", "app-shell": "App command" };

/** Copilot reports raw ids ("claude-haiku-5.5", "gpt-6-luna"); other workers send display names already. */
export const modelName = (m: string): string => (/^[a-z0-9.\-/]+$/.test(m) ? (formatModelName(m) ?? m).replace(/^Claude /, "") : m);

/** The job's recorded model (display name), else the worker's fixed model, else null. */
export const jobModel = (j: { worker: string; model?: string | null }): string | null => (j.model ? modelName(j.model) : WORKER_MODEL[j.worker] || null);

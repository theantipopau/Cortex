import type { Snapshot } from "../overlay/types";
import type {
  AttentionWallSnapshot, DelegateAttempt, EngineInfo, Job, RunStatus, TelemetrySnapshot, WorkerInfo,
} from "../workspace/api";

export interface WallPane {
  paneId: string;
  workerId: string;
  label: string;
  kind: "advisor" | "worker";
  state?: string;
}

export interface WallSession {
  project: { id: string; name: string };
  panes: WallPane[];
}

export interface WallTask {
  id: string;
  title: string;
  status: "ready" | "running" | "blocked" | "awaiting_review" | "completed";
  worker: string | null;
  reason: string;
  nextAction: string;
  linkedJobCount: number;
}

export interface WallTasks {
  readOnly: true;
  counts: { ready: number; running: number; blocked: number; awaiting_review: number; completed: number; total: number };
  current: WallTask | null;
  active: WallTask[];
  blocked: WallTask[];
  awaitingReview: WallTask[];
  tasks: WallTask[];
}

export interface WallState {
  revision: number;
  generatedAt: number;
  project: WallSession | null;
  engine: EngineInfo | null;
  workers: WorkerInfo[];
  jobs: Job[];
  delegates: DelegateAttempt[];
  snaps: Record<string, Snapshot>;
  telemetry: TelemetrySnapshot | null;
  plan: string | null;
  tasks: WallTasks | null;
  attention: AttentionWallSnapshot;
  run: RunStatus | null;
  decisions?: { open: number; items: { id: string; question: string; blocking: boolean }[] };
  revisions: { state: number; attention: number; telemetryAt: number | null };
}

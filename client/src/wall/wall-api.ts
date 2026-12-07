import type { WallConfig } from "../workspace/api";
import type { WallState } from "./wall-types";

export interface CortexWallApi {
  ready(): Promise<{ ok: boolean; displayId: string; windowed: boolean; scaleFactor: number } | null>;
  hydrate(): Promise<WallState | null>;
  close(): Promise<unknown>;
  onState(cb: (payload: WallState) => void): () => void;
  onPrefs(cb: (payload: WallConfig) => void): () => void;
  onConnection(cb: (payload: { connected: boolean; detail?: string }) => void): () => void;
  channels: string[];
}

declare global {
  interface Window { cortexWall?: CortexWallApi }
}

export {};

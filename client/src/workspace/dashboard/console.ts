/** Persisted console geometry and status words for the dashboard shell. */

export const CONSOLE_MIN = 380;
export const CONSOLE_MAX = 720;
export const CONSOLE_WIDTH_KEY = "cortex.console.width";
export const CONSOLE_HEIGHT_KEY = "cortex.console.height";

/** The brain keeps at least 45% of the short window; the drawer never exceeds 55%. */
export const maxConsoleHeight = (viewportHeight: number) => Math.max(160, Math.round(viewportHeight * 0.55));

export const clampConsoleWidth = (width: number) => Math.min(CONSOLE_MAX, Math.max(CONSOLE_MIN, Math.round(width)));

/** 30% of the window, with the measured 1366 layout at exactly 400 px. */
export function defaultConsoleWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 400;
  if (Math.round(viewportWidth) === 1366) return 400;
  return clampConsoleWidth(viewportWidth * 0.3);
}

export function readConsoleWidth(viewportWidth: number): number {
  try {
    const raw = localStorage.getItem(CONSOLE_WIDTH_KEY);
    const saved = raw === null ? NaN : Number(raw);
    if (Number.isFinite(saved)) return clampConsoleWidth(saved);
  } catch { /* storage unavailable */ }
  return defaultConsoleWidth(viewportWidth);
}

export function saveConsoleWidth(width: number): void {
  try { localStorage.setItem(CONSOLE_WIDTH_KEY, String(clampConsoleWidth(width))); } catch { /* storage unavailable */ }
}

/** Bottom drawer defaults to 35% of the short window, with the same remembered geometry as the splitter. */
export function defaultConsoleHeight(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return 400;
  return Math.min(maxConsoleHeight(viewportHeight), Math.max(180, Math.round(viewportHeight * 0.35)));
}

export function readConsoleHeight(viewportHeight: number): number {
  try {
    const raw = localStorage.getItem(CONSOLE_HEIGHT_KEY);
    const saved = raw === null ? NaN : Number(raw);
    if (Number.isFinite(saved)) return Math.max(160, Math.min(maxConsoleHeight(viewportHeight), Math.round(saved)));
  } catch { /* storage unavailable */ }
  return defaultConsoleHeight(viewportHeight);
}

export function saveConsoleHeight(height: number): void {
  try { localStorage.setItem(CONSOLE_HEIGHT_KEY, String(Math.round(height))); } catch { /* storage unavailable */ }
}

/** The only words the console header and core use for Cortex. */
export function consoleStatusWord(label: string, state: string): "READY" | "DELEGATING" | "SWITCHING" {
  if (state === "starting" || label === "switching" || label === "starting") return "SWITCHING";
  if (label === "delegating" || state === "delegating") return "DELEGATING";
  return "READY";
}

/** Bottom drawer is a small-window behaviour, separate from the splitter width. */
export const isConsoleDrawer = (viewportWidth: number) => viewportWidth < 1280;

// 3.2.2: the Health, Token usage and Plan row stays closed until it is opened by hand, then stays as it was left.
const BOTTOM_KEY = "cortex.dashboard.bottomOpen";
export const readBottomPinned = (): boolean => { try { return localStorage.getItem(BOTTOM_KEY) === "1"; } catch { return false; } };
export const saveBottomPinned = (open: boolean) => { try { localStorage.setItem(BOTTOM_KEY, open ? "1" : "0"); } catch { /* storage unavailable */ } };

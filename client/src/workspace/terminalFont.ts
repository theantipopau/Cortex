export const TERM_FONT_MIN = 10;
export const TERM_FONT_MAX = 16;
export const TERM_FONT_STEP = 0.5;
export const CORTEX_FONT_SIZE = 12.5;
export const WORKER_FONT_SIZE = 12;

export const terminalFontKey = (paneId: string) => `cortex.term.font.${paneId}`;

export function clampTerminalFont(size: number): number {
  if (!Number.isFinite(size)) return CORTEX_FONT_SIZE;
  return Math.round(Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, size)) * 2) / 2;
}

export function readTerminalFont(paneId: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(terminalFontKey(paneId));
    const saved = raw === null ? NaN : Number(raw);
    return Number.isFinite(saved) ? clampTerminalFont(saved) : clampTerminalFont(fallback);
  } catch {
    return clampTerminalFont(fallback);
  }
}

export function saveTerminalFont(paneId: string, size: number): void {
  try { localStorage.setItem(terminalFontKey(paneId), String(clampTerminalFont(size))); } catch { /* storage unavailable */ }
}

export function formatTerminalFont(size: number): string {
  return `${Number.isInteger(size) ? size : size.toFixed(1)}px`;
}

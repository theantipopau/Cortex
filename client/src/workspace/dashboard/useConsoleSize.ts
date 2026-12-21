import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { clampConsoleWidth, isConsoleDrawer, maxConsoleHeight, readConsoleHeight, readConsoleWidth, saveConsoleHeight, saveConsoleWidth } from "./console";

/** The Cortex column's width (or the drawer's height on a narrow window), dragged or moved with the arrow keys. */
export function useConsoleSize(consoleFocus: boolean) {
  const [consoleWidth, setConsoleWidth] = useState(() => (typeof window === "undefined" ? 400 : readConsoleWidth(window.innerWidth)));
  const [consoleHeight, setConsoleHeight] = useState(() => (typeof window === "undefined" ? 400 : readConsoleHeight(window.innerHeight)));
  const [drawerMode, setDrawerMode] = useState(() => (typeof window === "undefined" ? false : isConsoleDrawer(window.innerWidth)));
  const splitterCleanup = useRef<(() => void) | null>(null);
  useEffect(() => {
    const onResize = () => setDrawerMode(isConsoleDrawer(window.innerWidth));
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => () => splitterCleanup.current?.(), []);

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (consoleFocus) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let width = consoleWidth;
    let height = consoleHeight;
    const move = (ev: PointerEvent) => {
      if (drawerMode) {
        height = Math.max(240, Math.min(maxConsoleHeight(window.innerHeight), consoleHeight + startY - ev.clientY));
        setConsoleHeight(height);
      } else {
        width = clampConsoleWidth(consoleWidth + startX - ev.clientX);
        setConsoleWidth(width);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      splitterCleanup.current = null;
      if (drawerMode) saveConsoleHeight(height); else saveConsoleWidth(width);
    };
    splitterCleanup.current = up;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (consoleFocus) return;
    const step = e.shiftKey ? 40 : 16;
    if (!drawerMode && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const next = clampConsoleWidth(consoleWidth + (e.key === "ArrowLeft" ? step : -step));
      setConsoleWidth(next); saveConsoleWidth(next);
    } else if (drawerMode && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      setConsoleHeight((h) => { const next = Math.max(240, Math.min(Math.round(window.innerHeight * 0.7), h + (e.key === "ArrowUp" ? step : -step))); saveConsoleHeight(next); return next; });
    }
  };
  return { consoleWidth, consoleHeight, drawerMode, startResize, resizeKey };
}

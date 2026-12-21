import { useEffect, useRef, type RefObject } from "react";

/** A popover closes on Escape anywhere, or on a press outside `box` (which holds its button too). */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close); latest.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) latest.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Focus goes back to the button that opened it, not to the top of the page.
      if (box.current?.contains(document.activeElement)) box.current.querySelector<HTMLElement>("[aria-expanded]")?.focus();
      latest.current();
    };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open, box]);
}

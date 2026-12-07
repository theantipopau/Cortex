import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import type { OverlayApi, PtyState } from "./api";
import {
  CORTEX_FONT_SIZE, TERM_FONT_STEP, clampTerminalFont, formatTerminalFont, readTerminalFont, saveTerminalFont,
} from "./terminalFont";

const RESIZE_MS = 100;

const TERMINAL_THEME = {
  background: "#0C0D10",
  foreground: "#E7E8EC",
  cursor: "#A78BFA",
  selectionBackground: "rgba(167,139,250,.25)",
  black: "#0B1418",
  red: "#FF5470",
  green: "#3DDC84",
  yellow: "#F5B942",
  blue: "#5AA9FF",
  magenta: "#B07CFF",
  cyan: "#5EEAD4",
  white: "#C9D6D4",
  brightBlack: "#30373B",
  brightRed: "#FF6E85",
  brightGreen: "#5AE196",
  brightYellow: "#F7C45E",
  brightBlue: "#73B6FF",
  brightMagenta: "#BC90FF",
  brightCyan: "#4DEACE",
  brightWhite: "#D1DCDA",
};

/**
 * Dashboard tabs and worker cards keep their terminals mounted inside `hidden`
 * containers. The context lets those panes tell the terminal when it is actually
 * displayed without unmounting/recreating xterm.
 */
export const TerminalVisibilityContext = createContext(true);

type CellSize = { width: number; height: number };

/** FitAddon subtracts a fixed scrollbar/overview-ruler allowance. The pane uses an overlay scrollbar, so measure the actual host content box instead. */
function contentBoxSize(term: Terminal, host: HTMLElement): { cols: number; rows: number } | null {
  const core = (term as unknown as {
    _core?: { _renderService?: { dimensions?: { css?: { cell?: CellSize } } } };
  })._core;
  const cell = core?._renderService?.dimensions?.css?.cell;
  if (!cell || !(cell.width > 0) || !(cell.height > 0)) return null;

  const style = getComputedStyle(host);
  const px = (value: string) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  };
  const width = Math.max(0, host.clientWidth - px(style.paddingLeft) - px(style.paddingRight));
  const height = Math.max(0, host.clientHeight - px(style.paddingTop) - px(style.paddingBottom));
  if (width < 1 || height < 1) return null;
  return {
    cols: Math.max(2, Math.floor(width / cell.width)),
    rows: Math.max(1, Math.floor(height / cell.height)),
  };
}

export function TerminalPane({ paneId, label, state, api, getInitial, active = true, visible, focusKey, slotId, tabId, header, defaultFontSize = CORTEX_FONT_SIZE }: {
  paneId: string; label: string; state: PtyState; api: OverlayApi;
  /** buffered output captured before this pane mounted; written first, then live data follows */
  getInitial?: () => string; active?: boolean; visible?: boolean; focusKey?: number; slotId?: string; tabId?: string;
  defaultFontSize?: number;
  /** replaces the default title row */
  header?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const last = useRef({ c: 0, r: 0 });
  const prevState = useRef<PtyState | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const contextVisible = useContext(TerminalVisibilityContext);
  const shown = visible ?? contextVisible;
  const shownRef = useRef(shown);
  const fontReady = useRef(false);
  const fontRef = useRef(CORTEX_FONT_SIZE);
  const defaultFontRef = useRef(defaultFontSize);
  defaultFontRef.current = defaultFontSize;
  const zoomTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [zoomLabel, setZoomLabel] = useState<string | null>(null);
  // Ctrl+F finds text in the scrollback (29 Nov); Enter next, Shift+Enter previous, Esc closes.
  const searchRef = useRef<SearchAddon | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const findInput = useRef<HTMLInputElement>(null);
  const find = (text: string, back = false) => {
    const search = searchRef.current;
    if (!search || !text) return;
    if (back) search.findPrevious(text, { incremental: false });
    else search.findNext(text, { incremental: false });
  };
  const closeFind = () => { setFindOpen(false); searchRef.current?.clearDecorations?.(); termRef.current?.focus(); };

  const changeFont = (next: number) => {
    const size = clampTerminalFont(next);
    const term = termRef.current;
    if (!term) return;
    fontRef.current = size;
    saveTerminalFont(paneId, size);
    term.options.fontSize = size;
    setZoomLabel(formatTerminalFont(size));
    if (zoomTimer.current !== undefined) clearTimeout(zoomTimer.current);
    zoomTimer.current = setTimeout(() => setZoomLabel(null), 2000);
    // xterm recalculates its cell metrics after the option setter returns.
    setTimeout(() => fitRef.current?.(), 0);
  };

  useEffect(() => () => {
    if (zoomTimer.current !== undefined) clearTimeout(zoomTimer.current);
  }, []);

  useEffect(() => {
    const el = host.current!;
    const initialFont = readTerminalFont(paneId, defaultFontRef.current ?? CORTEX_FONT_SIZE);
    fontRef.current = initialFont;
    const term = new Terminal({
      scrollback: 5000,
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, monospace',
      fontSize: initialFont,
      // 1.2 line height and softer bold read closer to a chat transcript than a packed console (28 Nov).
      lineHeight: 1.2,
      fontWeight: "400",
      fontWeightBold: "600",
      letterSpacing: 0,
      customGlyphs: true,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 4.5,
      theme: TERMINAL_THEME,
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    const unicode = new Unicode11Addon();
    term.loadAddon(unicode);
    if (term.unicode) term.unicode.activeVersion = "11";
    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;
    // URLs open in the default browser through the main window's open handler.
    term.loadAddon(new WebLinksAddon((_e, uri) => { window.open(uri, "_blank", "noopener"); }));
    term.open(el);
    // Copy and paste go through main: the renderer clipboard permission is refused and the app menu has
    // no Edit roles, so Ctrl+V reached the CLI as nothing (28 Nov). term.paste keeps bracketed paste.
    const pasteClipboard = () => {
      if (!api.clipboardRead) return;
      void api.clipboardRead().then((text) => { if (text) term.paste(text); }).catch(() => { /* clipboard busy */ });
    };
    const copySelection = () => {
      const text = term.getSelection();
      if (!text || !api.clipboardWrite) return false;
      void api.clipboardWrite(text);
      term.clearSelection();
      return true;
    };
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (!copySelection()) pasteClipboard();
    };
    el.addEventListener("contextmenu", onContextMenu);
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && !e.metaKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if ((e.ctrlKey && key === "v") || (e.shiftKey && !e.ctrlKey && e.key === "Insert")) {
          e.preventDefault();
          pasteClipboard();
          return false;
        }
        // Ctrl+C copies only when text is selected; otherwise it stays the interrupt key.
        if (e.ctrlKey && key === "c" && (e.shiftKey || term.hasSelection())) {
          e.preventDefault();
          copySelection();
          return false;
        }
      }
      if (e.type !== "keydown" || !e.ctrlKey || e.metaKey || e.altKey) return true;
      if (e.key.toLowerCase() === "f" && !e.shiftKey) {
        e.preventDefault();
        setFindOpen(true);
        setTimeout(() => { findInput.current?.focus(); findInput.current?.select(); }, 0);
        return false;
      }
      if (e.key === "=" || e.key === "+" || e.code === "Equal") {
        e.preventDefault();
        changeFont(fontRef.current + TERM_FONT_STEP);
        return false;
      }
      if (e.key === "-" || e.code === "Minus") {
        e.preventDefault();
        changeFont(fontRef.current - TERM_FONT_STEP);
        return false;
      }
      if (e.key === "0" || e.code === "Digit0") {
        e.preventDefault();
        changeFont(defaultFontRef.current ?? CORTEX_FONT_SIZE);
        return false;
      }
      return true;
    });
    let webgl: WebglAddon | null = null;
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => { try { webgl?.dispose(); } catch { /* renderer already gone */ } webgl = null; });
      term.loadAddon(webgl);
    } catch { webgl = null; }

    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let pending: { cols: number; rows: number } | null = null;
    const clearPending = () => {
      if (resizeTimer !== undefined) clearTimeout(resizeTimer);
      resizeTimer = undefined;
      pending = null;
    };
    const isVisible = () => shownRef.current
      && el.isConnected
      && !el.closest("[hidden]")
      && el.getClientRects().length > 0;
    const commit = () => {
      resizeTimer = undefined;
      const size = pending;
      if (!size || size.cols < 1 || size.rows < 1) return;
      if (last.current.c === size.cols && last.current.r === size.rows) return;
      last.current = { c: size.cols, r: size.rows };
      void api.ptyResize(paneId, size.cols, size.rows);
    };
    const fitNow = () => {
      // The first fit must wait for JetBrains Mono; otherwise FitAddon measures
      // fallback cells and the PTY receives a column count that is slightly wrong.
      if (!fontReady.current || !isVisible()) return;
      try { fit.fit(); } catch { /* host not laid out yet */ }
      const measured = contentBoxSize(term, el);
      if (measured && (measured.cols !== term.cols || measured.rows !== term.rows)) {
        try { term.resize(measured.cols, measured.rows); } catch { /* ignore a transient renderer failure */ }
      }
      const { cols, rows } = term;
      if (cols < 1 || rows < 1) return;
      pending = { cols, rows };
      if (resizeTimer !== undefined) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(commit, RESIZE_MS);
    };
    fitRef.current = fitNow;
    cancelRef.current = clearPending;

    const onWin = () => { fitNow(); };
    window.addEventListener("resize", onWin);
    const ro = new ResizeObserver(fitNow);
    ro.observe(el);
    last.current = { c: 0, r: 0 };

    let cancelled = false;
    let fontSettled = false;
    const settleFonts = () => {
      if (cancelled || fontSettled) return;
      fontSettled = true;
      fontReady.current = true;
      fitNow();
    };
    const fonts = document.fonts;
    if (fonts && typeof fonts.load === "function") {
      void fonts.load('13px "JetBrains Mono"').then(settleFonts, settleFonts);
      fonts.addEventListener?.("loadingdone", settleFonts);
    } else {
      settleFonts();
    }

    const initial = getInitial?.();
    if (initial) term.write(initial);
    const keys = term.onData((d) => { void api.ptyWrite(paneId, d); });
    const off = api.on("pty:data", (e) => { if (e.paneId === paneId) term.write(e.data); });
    return () => {
      cancelled = true;
      cancelRef.current = null;
      fitRef.current = null;
      clearPending();
      fonts?.removeEventListener?.("loadingdone", settleFonts);
      window.removeEventListener("resize", onWin);
      el.removeEventListener("contextmenu", onContextMenu);
      off(); keys.dispose(); ro.disconnect(); term.dispose(); termRef.current = null; searchRef.current = null;
    };
    // getInitial is stable per Workspace; deliberately not a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, api]);

  // Fit when a hidden tab/panel is shown. The mount stays intact so xterm keeps
  // its buffer and renderer; only dimensions are recalculated.
  useEffect(() => {
    shownRef.current = shown;
    if (!shownRef.current) cancelRef.current?.();
    else fitRef.current?.();
  }, [shown]);

  // a restarted pty comes up at its default size: send ours again
  useEffect(() => { if (state !== prevState.current && state === "running" && prevState.current) { last.current = { c: 0, r: 0 }; fitRef.current?.(); } prevState.current = state; }, [state]);

  useEffect(() => { if (active && shownRef.current) termRef.current?.focus(); }, [active, focusKey]);

  const dead = state !== "running";
  return (
    <section className="ov-frame ws-pane" aria-label={`${label} terminal`} id={slotId} role={tabId ? "tabpanel" : undefined} aria-labelledby={tabId}>
      {header ?? <h2 className="ov-h">{label}{dead && <span className="ov-badge ov-stale">{state}</span>}</h2>}
      <div className="ws-term-frame"><div className="ws-term" ref={host} /></div>
      {zoomLabel && <span className="ws-term-zoom" role="status" aria-live="polite">{zoomLabel}</span>}
      {findOpen && (
        <div className="ws-term-find" role="search">
          <input
            ref={findInput} value={findText} placeholder="Find" aria-label={`Find in ${label}`} spellCheck={false}
            onChange={(e) => { setFindText(e.target.value); find(e.target.value); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); find(findText, e.shiftKey); }
              else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
            }}
          />
          <button type="button" aria-label="Previous match" onClick={() => find(findText, true)}>↑</button>
          <button type="button" aria-label="Next match" onClick={() => find(findText)}>↓</button>
          <button type="button" aria-label="Close find" onClick={closeFind}>×</button>
        </div>
      )}
    </section>
  );
}

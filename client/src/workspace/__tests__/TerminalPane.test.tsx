import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { OverlayApi } from "../api";

const opts: Record<string, unknown>[] = [];
const terms: FakeTerm[] = [];
let contextLoss: (() => void) | null = null;
let webglDisposed = false;

interface FakeTerm {
  options: Record<string, unknown>;
  unicode: { activeVersion: string };
  loadAddon(addon: unknown): void;
  attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean): void;
  keyHandler?: (e: KeyboardEvent) => boolean;
  pasted: string[];
  selection: string;
}

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown>;
    unicode = { activeVersion: "6" };
    keyHandler?: (e: KeyboardEvent) => boolean;
    pasted: string[] = [];
    selection = "";
    paste(t: string) { this.pasted.push(t); }
    getSelection() { return this.selection; }
    hasSelection() { return this.selection.length > 0; }
    clearSelection() { this.selection = ""; }
    constructor(o: Record<string, unknown>) { this.options = o; opts.push(o); terms.push(this as unknown as FakeTerm); }
    loadAddon() {} open() {} write() {} focus() {} dispose() {}
    onData() { return { dispose() {} }; }
    attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean) { this.keyHandler = cb; }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss(cb: () => void) { contextLoss = cb; }
    dispose() { webglDisposed = true; }
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
const searches: string[] = [];
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class { findNext(t: string) { searches.push(`next:${t}`); return true; } findPrevious(t: string) { searches.push(`prev:${t}`); return true; } clearDecorations() {} },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
import { TerminalPane } from "../TerminalPane";

class RO { observe() {} disconnect() {} unobserve() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
const api = { ptyWrite: vi.fn(), ptyResize: vi.fn(), on: vi.fn(() => () => {}) } as unknown as OverlayApi;

afterEach(() => {
  opts.length = 0; terms.length = 0; contextLoss = null; webglDisposed = false;
  vi.useRealTimers();
  try { localStorage.removeItem("cortex.term.font.p"); localStorage.removeItem("cortex.term.font.w"); } catch { /* storage unavailable */ }
});

describe("TerminalPane rendering", () => {
  // 29 Nov: Ctrl+F opens a find box over the scrollback; Enter finds next, Shift+Enter previous, Esc closes.
  it("opens find on Ctrl+F and searches the scrollback", () => {
    searches.length = 0;
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    const t = terms[0]!;
    act(() => { expect(t.keyHandler!(new KeyboardEvent("keydown", { key: "f", ctrlKey: true }))).toBe(false); });
    const input = screen.getByRole("textbox", { name: "Find in P" });
    act(() => { fireEvent.change(input, { target: { value: "error" } }); });
    act(() => { fireEvent.keyDown(input, { key: "Enter", shiftKey: true }); });
    expect(searches).toEqual(["next:error", "prev:error"]);
    act(() => { fireEvent.keyDown(input, { key: "Escape" }); });
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("pastes the clipboard on Ctrl+V and copies a selection on Ctrl+C without eating the interrupt", async () => {
    const clipboardRead = vi.fn(async () => "hello\nworld");
    const clipboardWrite = vi.fn(async () => true);
    render(<TerminalPane paneId="p" label="P" state="running" api={{ ...api, clipboardRead, clipboardWrite } as unknown as OverlayApi} />);
    const t = terms[0]!;
    const key = (k: string, ctrl = true) => t.keyHandler!(new KeyboardEvent("keydown", { key: k, ctrlKey: ctrl }));
    await act(async () => { expect(key("v")).toBe(false); });
    expect(t.pasted).toEqual(["hello\nworld"]);
    expect(key("c")).toBe(true); // nothing selected: Ctrl+C reaches the CLI as an interrupt
    t.selection = "copied";
    expect(key("c")).toBe(false);
    expect(clipboardWrite).toHaveBeenCalledWith("copied");
  });

  it("uses the dashboard terminal theme and readable box-drawing settings", () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    // 28 Nov spec change: Alex asked for a CLI closer to a chat transcript, so 1.2 line height and a
    // Cascadia Code fallback; customGlyphs still draws box lines across the full cell.
    expect(opts[0]).toMatchObject({
      allowProposedApi: true,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.2,
      letterSpacing: 0,
      customGlyphs: true,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      theme: {
        // 3.1.6: terminals sit on the Graphite base with the brand text colour.
        background: "#0C0D10",
        foreground: "#E7E8EC",
        // 3.1.6: the look splits the old teal; the cursor and selection take the brand violet.
        cursor: "#A78BFA",
        selectionBackground: "rgba(167,139,250,.25)",
        black: "#0B1418",
        red: "#FF5470",
        green: "#3DDC84",
        yellow: "#F5B942",
        blue: "#5AA9FF",
        magenta: "#B07CFF",
        // 3.1.6: ANSI cyan moves off the old teal to the live mint.
        cyan: "#5EEAD4",
        white: "#C9D6D4",
        brightBlack: "#30373B",
        brightRed: "#FF6E85",
        brightCyan: "#4DEACE",
      },
    });
  });

  it("activates Unicode 11 and disposes WebGL on context loss", () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    expect(terms[0]!.unicode.activeVersion).toBe("11");
    expect(contextLoss).toBeTypeOf("function");
    contextLoss!();
    expect(webglDisposed).toBe(true);
  });

  it("uses 12.5 px for Cortex and 12 px for worker panes", () => {
    const view = render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    expect(opts[0]!.fontSize).toBe(12.5);
    view.unmount();
    render(<TerminalPane paneId="w" label="W" state="running" api={api} defaultFontSize={12} />);
    expect(opts[1]!.fontSize).toBe(12);
  });

  it("zooms in 0.5 steps, resets with Ctrl+0, persists per pane and shows a 2 s indicator", () => {
    vi.useFakeTimers();
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    const term = terms[0]!;
    const key = (key: string, code: string) => {
      const event = new KeyboardEvent("keydown", { key, code, ctrlKey: true, cancelable: true });
      act(() => { term.keyHandler!(event); });
      return event;
    };

    key("=", "Equal");
    expect(term.options.fontSize).toBe(13);
    expect(screen.getByText("13px")).toBeInTheDocument();
    expect(localStorage.getItem("cortex.term.font.p")).toBe("13");

    act(() => vi.advanceTimersByTime(1999));
    expect(screen.getByText("13px")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2));
    expect(screen.queryByText("13px")).toBeNull();

    key("-", "Minus");
    expect(term.options.fontSize).toBe(12.5);
    key("0", "Digit0");
    expect(term.options.fontSize).toBe(12.5);
    expect(term.keyHandler!(new KeyboardEvent("keydown", { key: "a", ctrlKey: true }))).toBe(true);
  });

  it("clamps zoom to 10-16 px", () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    const term = terms[0]!;
    for (let i = 0; i < 10; i += 1) {
      act(() => { term.keyHandler!(new KeyboardEvent("keydown", { key: "-", code: "Minus", ctrlKey: true })); });
    }
    expect(term.options.fontSize).toBe(10);
    for (let i = 0; i < 20; i += 1) {
      act(() => { term.keyHandler!(new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true })); });
    }
    expect(term.options.fontSize).toBe(16);
  });
});

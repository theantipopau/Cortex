import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { OverlayApi } from "../api";

const fitCalls = vi.fn();
const size = { cols: 80, rows: 24 };
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    unicode = { activeVersion: "6" };
    get cols() { return size.cols; } get rows() { return size.rows; }
    loadAddon() {} open() {} write() {} focus() {} dispose() {}
    onData() { return { dispose() {} }; }
    resize(cols: number, rows: number) { size.cols = cols; size.rows = rows; }
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() { fitCalls(); } } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
import { TerminalPane } from "../TerminalPane";

let roCb: () => void = () => {};
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { constructor(cb: () => void) { roCb = cb; } observe() {} disconnect() {} };

const api = { ptyWrite: vi.fn(), ptyResize: vi.fn(), on: vi.fn(() => () => {}) } as unknown as OverlayApi;
const originalFonts = document.fonts;
const fonts = {
  load: vi.fn<(font: string) => Promise<FontFace[]>>(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
};
let resolveFonts: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  size.cols = 80;
  size.rows = 24;
  fitCalls.mockClear();
  vi.mocked(api.ptyResize).mockClear();
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    return (this.closest("[hidden]") ? [] : [{ width: 800, height: 600 }]) as unknown as DOMRectList;
  });
  fonts.load.mockReset();
  fonts.load.mockImplementation(() => new Promise<FontFace[]>((resolve) => { resolveFonts = () => resolve([]); }));
  fonts.addEventListener.mockClear();
  fonts.removeEventListener.mockClear();
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(document, "fonts", { configurable: true, value: originalFonts });
});

async function releaseFonts() {
  await act(async () => {
    resolveFonts?.();
    await Promise.resolve();
  });
}

describe("TerminalPane pty resize", () => {
  it("waits for JetBrains Mono before the first fit, then sends the measured size", async () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    expect(fonts.load).toHaveBeenCalledWith('13px "JetBrains Mono"');
    expect(fitCalls).not.toHaveBeenCalled();
    expect(api.ptyResize).not.toHaveBeenCalled();

    await releaseFonts();
    expect(fitCalls).toHaveBeenCalledTimes(1);
    expect(api.ptyResize).not.toHaveBeenCalled(); // trailing debounce

    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenCalledTimes(1);
    expect(api.ptyResize).toHaveBeenLastCalledWith("p", 80, 24);
  });

  it("debounces splitter/container changes and skips identical sizes", async () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    await releaseFonts();
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenCalledTimes(1);
    vi.mocked(api.ptyResize).mockClear();

    roCb();
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).not.toHaveBeenCalled();

    size.cols = 120;
    size.rows = 40;
    roCb(); roCb(); roCb();
    expect(api.ptyResize).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenCalledTimes(1);
    expect(api.ptyResize).toHaveBeenLastCalledWith("p", 120, 40);
  });

  it("does not fit or resize while hidden, and fits when the tab is shown", async () => {
    const view = render(<TerminalPane paneId="p" label="P" state="running" api={api} visible={false} />);
    await releaseFonts();
    act(() => vi.advanceTimersByTime(100));
    expect(fitCalls).not.toHaveBeenCalled();
    expect(api.ptyResize).not.toHaveBeenCalled();

    view.rerender(<TerminalPane paneId="p" label="P" state="running" api={api} visible />);
    expect(fitCalls).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenCalledWith("p", 80, 24);
  });

  it("does not fit a terminal whose ancestor is still display:none", async () => {
    const hidden = document.createElement("div");
    hidden.hidden = true;
    document.body.appendChild(hidden);
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />, { container: hidden });
    await releaseFonts();
    act(() => vi.advanceTimersByTime(100));
    expect(fitCalls).not.toHaveBeenCalled();
    expect(api.ptyResize).not.toHaveBeenCalled();

    hidden.hidden = false;
    roCb();
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenCalledWith("p", 80, 24);
  });

  it("refits after a window event", async () => {
    render(<TerminalPane paneId="p" label="P" state="running" api={api} />);
    await releaseFonts();
    act(() => vi.advanceTimersByTime(100));
    vi.mocked(api.ptyResize).mockClear();

    size.cols = 100;
    window.dispatchEvent(new Event("resize"));
    act(() => vi.advanceTimersByTime(100));
    expect(api.ptyResize).toHaveBeenLastCalledWith("p", 100, 24);
  });
});

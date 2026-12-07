import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionSnapshot } from "../api";
import type { AttentionItem } from "./attention";
import { AUTO_CLOSE_MS, AttentionCentre } from "./AttentionCentre";

const NOW = Date.parse("2026-11-04T20:37:00.000Z");
const item = (over: Partial<AttentionItem> = {}): AttentionItem => ({
  id: "stale:claude-week", kind: "stale", severity: "degraded", category: "Usage",
  title: "Claude week reading is stale", detail: "Last saved 3h ago.", sourceId: "claude-week",
  detectedAt: NOW - 3 * 3_600_000, updatedAt: NOW - 3 * 3_600_000, state: "active",
  action: { label: "Refresh usage", target: "usage" },
  fixHint: "Refresh usage or run the provider probe.", fingerprint: "stale|1", ...over,
});

const snapshot = (items: AttentionItem[], over: Partial<AttentionSnapshot> = {}): AttentionSnapshot => ({
  revision: 1, generatedAt: NOW, items, acknowledged: {}, resolved: [],
  counts: {
    active: items.filter((i) => i.state === "active").length,
    acknowledged: items.filter((i) => i.state === "acknowledged").length,
    resolved: 0, total: items.length,
  },
  ...over,
});

describe("Attention Centre closes itself", () => {
  afterEach(() => { vi.useRealTimers(); });
  // 3.1.5 GUI polish: no shouldAdvanceTime, so these tests never depend on wall-clock time.
  const setup = () => { vi.useFakeTimers(); return { click: (el: HTMLElement) => { fireEvent.click(el); } }; };
  const dialog = () => screen.queryByRole("dialog", { name: "Attention centre" });
  // The popup draws only while it has items or resolved history, so "empty" here still holds one resolved item.
  const cleared = () => snapshot([], { resolved: [{ ...item(), state: "resolved", resolvedAt: NOW }], counts: { active: 0, acknowledged: 0, resolved: 1, total: 0 } });

  it("closes itself once the last active matter is acknowledged", () => {
    const user = setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    rerender(<AttentionCentre snapshot={snapshot([item({ state: "acknowledged" })], { acknowledged: { "stale:claude-week": "stale|1" } })} now={NOW} onAction={() => {}} />);
    expect(dialog()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(AUTO_CLOSE_MS); });
    expect(dialog()).toBeNull();
  });

  it("closes itself when the last matter resolves on its own", () => {
    const user = setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    rerender(<AttentionCentre snapshot={cleared()} now={NOW} onAction={() => {}} />);
    act(() => { vi.advanceTimersByTime(AUTO_CLOSE_MS); });
    expect(dialog()).toBeNull();
  });

  it("stays open when opened while already empty", () => {
    const user = setup();
    render(<AttentionCentre snapshot={cleared()} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 0 items" }));
    act(() => { vi.advanceTimersByTime(2 * AUTO_CLOSE_MS); });
    expect(dialog()).not.toBeNull();
  });

  it("stays open if a new matter arrives before it closes", () => {
    const user = setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    rerender(<AttentionCentre snapshot={cleared()} now={NOW} onAction={() => {}} />);
    act(() => { vi.advanceTimersByTime(AUTO_CLOSE_MS - 100); });
    rerender(<AttentionCentre snapshot={snapshot([item({ id: "b", fingerprint: "b|1", title: "Freebuff session ended" })])} now={NOW} onAction={() => {}} />);
    act(() => { vi.advanceTimersByTime(AUTO_CLOSE_MS); });
    expect(dialog()).toHaveTextContent("Freebuff session ended");
  });

  it("unmounting before it closes leaves no timer behind", () => {
    const user = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender, unmount } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    rerender(<AttentionCentre snapshot={cleared()} now={NOW} onAction={() => {}} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    act(() => { vi.advanceTimersByTime(2 * AUTO_CLOSE_MS); });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("closed by hand and reopened before the timer, it stays open", () => {
    const user = setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    rerender(<AttentionCentre snapshot={cleared()} now={NOW} onAction={() => {}} />);
    user.click(screen.getByRole("button", { name: "Attention, 0 items" }));
    expect(dialog()).toBeNull();
    user.click(screen.getByRole("button", { name: "Attention, 0 items" }));
    act(() => { vi.advanceTimersByTime(2 * AUTO_CLOSE_MS); });
    expect(dialog()).not.toBeNull();
  });
});

describe("Attention Centre", () => {
  it("opens from the explicit status control and deep-links the action", async () => {
    const onAction = vi.fn();
    const user = userEvent.setup();
    render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={onAction} />);
    await user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    expect(screen.getByRole("dialog", { name: "Attention centre" })).toHaveTextContent("Claude week reading is stale");
    await user.click(screen.getByRole("button", { name: "Refresh usage" }));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ action: expect.objectContaining({ target: "usage" }) }));
  });

  it("requests acknowledgement and renders the acknowledged main-process snapshot", async () => {
    const onAcknowledge = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} onAcknowledge={onAcknowledge} />);
    await user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    await user.click(screen.getByRole("button", { name: "Acknowledge" }));
    expect(onAcknowledge).toHaveBeenCalledWith(expect.objectContaining({ id: "stale:claude-week" }));
    rerender(<AttentionCentre snapshot={snapshot([item({ state: "acknowledged" })], { acknowledged: { "stale:claude-week": "stale|1" } })} now={NOW} onAction={() => {}} onAcknowledge={onAcknowledge} />);
    expect(screen.getByRole("button", { name: "Attention, 0 items" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "View all" }));
    await user.click(screen.getByRole("tab", { name: /Acknowledged/ }));
    expect(screen.getByRole("dialog", { name: "Attention centre, all items" })).toHaveTextContent("Claude week reading is stale");
  });

  it("reactivates an acknowledged issue when the main snapshot has a new fingerprint", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Attention, 1 item" }));
    await user.click(screen.getByRole("button", { name: "Acknowledge" }));
    rerender(<AttentionCentre snapshot={snapshot([item({ detail: "Last saved 4h ago.", fingerprint: "stale|2" })])} now={NOW} onAction={() => {}} />);
    expect(screen.getByRole("button", { name: "Attention, 1 item" })).toBeInTheDocument();
  });

  it("renders the main process's last resolved items for the session", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AttentionCentre snapshot={snapshot([item()])} now={NOW} onAction={() => {}} />);
    rerender(<AttentionCentre snapshot={snapshot([], {
      resolved: [{ ...item(), state: "resolved", resolvedAt: NOW }],
      counts: { active: 0, acknowledged: 0, resolved: 1, total: 0 },
    })} now={NOW} onAction={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Attention, 0 items" }));
    await user.click(screen.getByRole("button", { name: "View all" }));
    await user.click(screen.getByRole("tab", { name: /Recently resolved/ }));
    expect(screen.getByRole("dialog", { name: "Attention centre, all items" })).toHaveTextContent("Claude week reading is stale");
  });
});

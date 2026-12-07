import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OverlayApi } from "../api";
import { TitleBar } from "../TitleBar";

const mk = () => ({
  winMinimize: vi.fn(async () => null), winToggleMaximize: vi.fn(async () => true), winClose: vi.fn(async () => null),
  winIsMaximized: vi.fn(async () => false), on: vi.fn(() => () => {}),
});

describe("TitleBar", () => {
  it("buttons call the window IPC and wall button calls onWall", async () => {
    const a = mk(); const onWall = vi.fn();
    render(<TitleBar api={a as unknown as OverlayApi} project="alpha" wall={false} onWall={onWall} />);
    expect(screen.getByText("Cortex")).toBeInTheDocument();
    expect(screen.getByText("alpha")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Minimise" }));
    await userEvent.click(screen.getByRole("button", { name: "Maximise" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Wall display" }));
    expect(a.winMinimize).toHaveBeenCalled();
    expect(a.winToggleMaximize).toHaveBeenCalled();
    expect(a.winClose).toHaveBeenCalled();
    expect(onWall).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("offers to close an idle Cortex session and passes closeIdle", async () => {
    const updateInstall = vi.fn(async () => ({ ok: true }));
    const a = {
      ...mk(),
      updateStatus: vi.fn(async () => ({
        source: "D:\\CortexReleases", current: "2.6.2",
        latest: { version: "2.7.0", file: "CortexOverlay-Setup-2.7.0.exe", sha256: "a".repeat(64) },
        available: true, error: null, lastCheck: null, busy: null, idleSession: true, disabled: false,
      })),
      updateInstall,
    };
    render(<TitleBar api={a as unknown as OverlayApi} wall={false} onWall={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: /Cortex 2.7.0 available/ }));
    await userEvent.click(screen.getByRole("button", { name: "Close idle session and update" }));
    expect(updateInstall).toHaveBeenCalledWith({ closeIdle: true });
  });

  it("settings button calls onSettings", async () => {
    const onSettings = vi.fn();
    render(<TitleBar api={mk() as unknown as OverlayApi} wall={false} onWall={() => {}} onSettings={onSettings} />);
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(onSettings).toHaveBeenCalled();
  });
});

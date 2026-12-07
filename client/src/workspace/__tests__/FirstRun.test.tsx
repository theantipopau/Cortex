import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FirstRun } from "../FirstRun";
import type { OverlayApi, SetupState } from "../api";

const state = { needed: true, done: false, migrated: false, needsReentry: false, userName: "the user" } as unknown as SetupState;

describe("FirstRun", () => {
  it("lists which AI tools are ready and saves the name", async () => {
    const api = {
      workersList: vi.fn(async () => [
        { id: "cortex", label: "Cortex", enabled: true, available: true },
        { id: "freebuff", label: "Freebuff", enabled: true, available: true },
        { id: "codex", label: "Codex", enabled: true, available: false, reason: "codex not installed" },
      ]),
      setupComplete: vi.fn(async () => ({ needed: false })),
      projectAdd: vi.fn(),
    };
    const done = vi.fn();
    render(<FirstRun api={api as unknown as OverlayApi} state={state} onDone={done} />);
    const list = await screen.findByRole("list", { name: "AI tools found" });
    expect(list.textContent).toContain("Freebuff ready");
    expect(list.textContent).toContain("Codex codex not installed");
    expect(list.textContent).not.toContain("Cortex");
    await userEvent.type(screen.getByLabelText("Your name"), "Sam");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(api.setupComplete).toHaveBeenCalledWith({ userName: "Sam" });
    expect(done).toHaveBeenCalled();
  });

  it("waits for the tool check and does not call a signed-out tool ready", async () => {
    const api = {
      workersList: vi.fn(async () => []),
      workersRecheck: vi.fn(async () => [{ id: "codex", label: "Codex", enabled: true, available: true, authFailed: true, reason: "signed out: run codex login in a terminal to sign in" }]),
    };
    render(<FirstRun api={api as unknown as OverlayApi} state={state} onDone={vi.fn()} />);
    const list = await screen.findByRole("list", { name: "AI tools found" });
    expect(list.textContent).toBe("Codex signed out: run codex login in a terminal to sign in");
    expect(api.workersList).not.toHaveBeenCalled();
  });

  it("gives a signed-out Claude user the CLI's own sign-in command, then shows the plan", async () => {
    const claude = { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, available: true };
    const api = {
      workersRecheck: vi.fn().mockResolvedValueOnce([{ ...claude, authFailed: true, reason: "signed out" }]).mockResolvedValue([{ ...claude, account: "Claude Max plan" }]),
      clipboardWrite: vi.fn(async () => true),
    };
    render(<FirstRun api={api as unknown as OverlayApi} state={state} onDone={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Copy command" }));
    expect(api.clipboardWrite).toHaveBeenCalledWith("claude auth login");
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/ready: Claude Max plan/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
  });
});

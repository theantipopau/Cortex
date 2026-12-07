import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { OverlayApi } from "../api";
import { Autopilot } from "../Autopilot";

describe("Autopilot", () => {
  it("shows goal, elapsed and time left, and the plan as read-only checkboxes", async () => {
    const now = Date.now();
    const api = { runStatus: vi.fn(async () => ({ goal: "Ship v2", startedAt: now - 600000, deadline: now + 6630000, remainingMs: 6630000 })), planRead: vi.fn(async () => "# Plan\n- [x] done thing\n- [ ] todo <b>x</b>") };
    render(<Autopilot api={api as unknown as OverlayApi} />);
    expect(await screen.findByText(/Ship v2/)).toHaveTextContent(/elapsed 10m · 1h 50m left/);
    expect(await screen.findByLabelText("done thing")).toBeChecked();
    expect(screen.getByLabelText("todo <b>x</b>")).not.toBeChecked();
    expect(screen.getByLabelText("done thing")).toBeDisabled();
  });
  it("renders nothing without a run", async () => {
    const api = { runStatus: vi.fn(async () => null), planRead: vi.fn() };
    const { container } = render(<Autopilot api={api as unknown as OverlayApi} />);
    await vi.waitFor(() => expect(api.runStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});

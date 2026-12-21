import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatHeader } from "./ChatHeader";

const sessions = [{ file: "a.jsonl", startedAt: Date.parse("2026-12-02T08:00:00Z"), lastAt: Date.parse("2026-12-02T09:00:00Z"), firstLine: "second plan" }];
const props = { tokens: 62000, compactAt: 100000, sessions, viewing: null, onPick: vi.fn(), onFresh: vi.fn(), onBackToLive: vi.fn(), onOpenMenu: vi.fn() };

describe("Chat header", () => {
  it("shows the context meter against the compaction point", () => {
    render(<ChatHeader {...props} />);
    expect(screen.getByText("62k of 100k")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Context used" })).toHaveAttribute("aria-valuenow", "62");
  });

  it("picks an earlier session, and shows Back to live while viewing one", () => {
    const onPick = vi.fn(); const onBackToLive = vi.fn();
    const { rerender } = render(<ChatHeader {...props} onPick={onPick} onBackToLive={onBackToLive} />);
    fireEvent.click(screen.getByRole("button", { name: /Sessions/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /second plan/ }));
    expect(onPick).toHaveBeenCalledWith("a.jsonl");
    rerender(<ChatHeader {...props} viewing={sessions[0]!} onPick={onPick} onBackToLive={onBackToLive} />);
    expect(screen.getByText(/Earlier session, read-only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to live" }));
    expect(onBackToLive).toHaveBeenCalled();
  });

  it("asks before starting a fresh session", () => {
    const onFresh = vi.fn();
    render(<ChatHeader {...props} onFresh={onFresh} />);
    fireEvent.click(screen.getByRole("button", { name: /Sessions/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Start a fresh session" }));
    expect(onFresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(onFresh).toHaveBeenCalledTimes(1);
  });

  it("closes the sessions menu on Escape or a click outside it, and offers Find", () => {
    const onFind = vi.fn();
    render(<div><ChatHeader {...props} onFind={onFind} /><p>outside</p></div>);
    fireEvent.click(screen.getByRole("button", { name: /Sessions/ }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sessions/ }));
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Find in chat" }));
    expect(onFind).toHaveBeenCalled();
  });

  it("measures against the engine's 100k default when the compaction point is unknown", () => {
    render(<ChatHeader {...props} compactAt={undefined} tokens={75000} />);
    expect(screen.getByText("75k of 100k")).toBeInTheDocument();
  });
});

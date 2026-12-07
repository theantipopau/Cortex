import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CommandPalette, matchCommands, type Command } from "./CommandPalette";

const cmds = (run = vi.fn()): Command[] => [
  { id: "a", group: "Decide", label: "D-29: Commit locally", hint: "Recommended · Commit the PIE evidence?", run },
  { id: "b", group: "Go", label: "Timeline", run: vi.fn() },
  { id: "c", group: "Job", label: "Fix the bot stall", hint: "Freebuff · done", run: vi.fn() },
];

describe("CommandPalette", () => {
  it("matches every word in any order across label, hint and group", () => {
    expect(matchCommands(cmds(), "commit d-29").map((c) => c.id)).toEqual(["a"]);
    expect(matchCommands(cmds(), "freebuff").map((c) => c.id)).toEqual(["c"]);
    expect(matchCommands(cmds(), "")).toHaveLength(3);
  });
  it("opens on Ctrl+K and runs the highlighted command on Enter", () => {
    const run = vi.fn();
    render(<CommandPalette commands={cmds(run)} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = screen.getByRole("textbox", { name: "Search commands" });
    fireEvent.change(input, { target: { value: "commit" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

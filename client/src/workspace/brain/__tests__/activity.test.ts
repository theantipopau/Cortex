import { describe, it, expect } from "vitest";
import { createActivity } from "../activity";

describe("activity", () => {
  it("keeps the latest non-empty line per pane", () => {
    const a = createActivity(() => 5);
    a.onData("p1", "\x1b[32mhello\x1b[0m\r\nworld\r\n\r\n");
    a.onData("p2", "other\n");
    expect(a.snapshot()).toEqual({ p1: { lastLine: "world", lastAt: 5 }, p2: { lastLine: "other", lastAt: 5 } });
  });
  it("drops lines containing an email address", () => {
    const a = createActivity();
    a.onData("p1", "working\nmail me at bob@example.com\n");
    expect(a.snapshot().p1!.lastLine).toBe("working");
    a.onData("p1", "x@y.io\n");
    expect(a.snapshot().p1!.lastLine).toBe("working");
  });
  it("caps lines at 120 chars", () => {
    const a = createActivity();
    a.onData("p1", "a".repeat(300));
    expect(a.snapshot().p1!.lastLine).toHaveLength(120);
  });
});

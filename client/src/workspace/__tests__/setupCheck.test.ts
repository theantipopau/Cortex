import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmEngine } from "../setupCheck";

afterEach(() => vi.restoreAllMocks());

describe("confirmEngine", () => {
  it("asks before Fable unless the plan is known to include it", () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmEngine("claude", "Claude Pro plan")).toBe(true);
    expect(confirmEngine("claude-fable", "Claude Max plan")).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(confirmEngine("claude-fable", "Claude Pro plan")).toBe(false);
    expect(confirmEngine("claude-fable")).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { BrainPanel } from "../dashboard/BrainPanel";

const core = (over = {}) => ({ engine: "Claude", model: "Opus", status: "idle", contextTokens: 75_000, ...over });
const show = (c: ReturnType<typeof core>) => render(<BrainPanel target={{ kind: "core" }} nodes={[]} core={c} links={[]} now={0} onClose={() => {}} onStartJob={() => {}} onTerminal={() => {}} onOpenJob={() => {}} />);

describe("BrainPanel core context", () => {
  it("measures context against the engine's compaction point", () => {
    show(core({ compactAt: 150_000 }));
    expect(screen.getByText("75k of 150k")).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Context used" }).getAttribute("max")).toBe("150000");
  });
  it("falls back to 200k when the engine reports no compaction point", () => {
    show(core());
    expect(screen.getByText("75k of 200k")).toBeTruthy();
  });
});

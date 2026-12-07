import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ToolGroup, relPath, toolSummary } from "./ToolGroup";
import type { ChatMessage } from "../../api";

type ToolMsg = Extract<ChatMessage, { role: "tool" }>;
const t = (name: string, input: ToolMsg["input"], label = ""): ToolMsg => ({ role: "tool", name, label, result: null, error: false, at: null, input });
const root = String.raw`E:\Game`;

describe("Tool rows in plain words (3.1.6 chat v2)", () => {
  it("sums up a mixed group in one sentence", () => {
    const list = [t("Edit", { path: String.raw`E:\Game\plan.md`, old: [], oldMore: 0, new: [], newMore: 0 }), t("Edit", { path: String.raw`E:\Game\crates\example-gpu\src\shadow.rs`, old: [], oldMore: 0, new: [], newMore: 0 }),
      t("Bash", { command: "cargo test" }), t("Read", { path: String.raw`E:\Game\a.rs` }), t("Read", { path: String.raw`E:\Game\b.rs` })];
    expect(toolSummary(list, root)).toBe("Edited plan.md, shadow.rs · ran 1 command · read 2 files");
  });

  it("shows paths relative to the project, and only the file name outside it", () => {
    expect(relPath(String.raw`E:\Game\crates\x.rs`, root)).toBe("crates/x.rs");
    expect(relPath("e:/game/crates/x.rs", root)).toBe("crates/x.rs");
    expect(relPath(String.raw`C:\Users\alice\notes.md`, root)).toBe("notes.md");
    expect(relPath(String.raw`E:\GameOther\y.rs`, root)).toBe("y.rs");
  });

  it("expands an Edit as a small red/green diff with +N more, and the chip has the full path on hover", () => {
    const old = Array.from({ length: 12 }, (_, i) => `old ${i}`);
    render(<ToolGroup list={[t("Edit", { path: String.raw`E:\Game\src\shadow.rs`, old, oldMore: 488, new: ["new 1"], newMore: 0 })]} live={false} projectRoot={root} />);
    expect(screen.getByText("src/shadow.rs")).toHaveAttribute("title", String.raw`E:\Game\src\shadow.rs`);
    fireEvent.click(screen.getByRole("button", { name: /Edited shadow.rs/ }));
    expect(screen.getByText("old 0").closest(".is-del")).not.toBeNull();
    expect(screen.getByText("new 1").closest(".is-add")).not.toBeNull();
    expect(screen.getByText("+488 more")).toBeInTheDocument();
  });
});

import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { DiffView, parseDiff } from "./DiffView";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts",
  "@@ -3,3 +3,3 @@ function go() {", " keep", "-old line", "+new line", " tail", "\\ No newline at end of file",
].join("\n");

// 29 Nov: the Tasks drawer shows a job's changed file as a diff with line numbers.
describe("DiffView", () => {
  it("parses hunks with old and new line numbers and drops git headers", () => {
    expect(parseDiff(DIFF)).toEqual([
      { kind: "hunk", text: "function go() {" },
      { kind: "ctx", text: "keep", old: 3, new: 3 },
      { kind: "del", text: "old line", old: 4 },
      { kind: "add", text: "new line", new: 4 },
      { kind: "ctx", text: "tail", old: 5, new: 5 },
      { kind: "note", text: "No newline at end of file" },
    ]);
  });

  it("loads the diff for the job's file and counts changes", async () => {
    const jobsDiff = vi.fn(async () => ({ file: "src/a.ts", diff: DIFF }));
    render(<DiffView api={{ jobsDiff }} jobId="a1b2" file="src/a.ts" />);
    await waitFor(() => expect(screen.getByLabelText("Diff of src/a.ts")).toBeInTheDocument());
    expect(jobsDiff).toHaveBeenCalledWith("a1b2", "src/a.ts");
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.getByText("−1")).toBeInTheDocument();
    // Syntax colours split a line into spans (29 Nov), so find the added cell by role and check its text.
    expect(screen.getByRole("cell", { name: "added" })).toHaveTextContent("new line");
  });

  it("explains an empty diff and shows errors", async () => {
    const { unmount } = render(<DiffView api={{ jobsDiff: async () => ({ file: "x", diff: "" }) }} jobId="a1b2" file="x" />);
    await waitFor(() => expect(screen.getByText(/already be committed/)).toBeInTheDocument());
    unmount();
    render(<DiffView api={{ jobsDiff: async () => ({ error: "not a changed file of this job" }) }} jobId="a1b2" file="x" />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("not a changed file of this job"));
  });
});

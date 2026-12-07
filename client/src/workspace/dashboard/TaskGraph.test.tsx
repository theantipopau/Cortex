import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TaskGraph, layoutTaskGraph } from "./TaskGraph";
import type { TaskView } from "../api";

const t = (id: string, deps: string[] = [], status: TaskView["status"] = "ready") => ({ id, title: `Task ${id}`, status, dependencyIds: deps });

// 29 Nov: the Tasks drawer can draw which task waits on which.
describe("TaskGraph", () => {
  it("places each task right of its dependencies and survives cycles and missing tasks", () => {
    const { nodes, edges } = layoutTaskGraph([t("a"), t("b", ["a"]), t("c", ["a", "b"]), t("d", ["gone"]), t("x", ["y"]), t("y", ["x"])]);
    const col = Object.fromEntries(nodes.map((n) => [n.id, n.col]));
    expect(col).toMatchObject({ a: 0, b: 1, c: 2, d: 0 });
    expect(edges).toContainEqual(["a", "b"]);
    expect(edges).toContainEqual(["b", "c"]);
    expect(edges.some(([from]) => from === "gone")).toBe(false);
  });

  it("opens a task when its node is clicked", () => {
    const onSelect = vi.fn();
    render(<TaskGraph tasks={[t("a", [], "completed"), t("b", ["a"], "running")] as unknown as TaskView[]} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Task b" }));
    expect(onSelect).toHaveBeenCalledWith("b");
  });
});

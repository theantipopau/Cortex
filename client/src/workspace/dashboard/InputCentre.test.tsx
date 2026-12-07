import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InputCentre } from "./InputCentre";
import type { Decision, TaskView } from "../api";

const decision: Decision = {
  id: "D-4", question: "Rebuild with a C++ log line?", context: "Editor must close.", recommended: "1", blocking: true,
  state: "open", createdAt: 0, options: [{ id: "1", label: "C++ log + rebuild", detail: "" }, { id: "2", label: "More probes", detail: "No rebuild" }],
};
const review = { id: "tsk_1", title: "Fix ai_count()", status: "awaiting_review", archived: false, updatedAt: 0, reason: "", warnings: [], latestJob: { summary: "Fixed and tested" } } as unknown as TaskView;

describe("InputCentre", () => {
  it("shows the count, marks the recommendation and answers in one click", async () => {
    const onAnswer = vi.fn(async () => null);
    render(<InputCentre decisions={[decision]} reviews={[review]} now={60000} onAnswer={onAnswer} onAccept={vi.fn(async () => null)} onOpenTask={vi.fn()} />);
    const btn = screen.getByRole("button", { name: "Your input, 2 waiting" });
    fireEvent.click(btn);
    const dialog = screen.getByRole("dialog", { name: "Your input" });
    expect(dialog).toHaveTextContent("D-4");
    expect(dialog).toHaveTextContent("Run paused");
    expect(screen.getByRole("button", { name: /C\+\+ log \+ rebuild.*Recommended/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /More probes/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith("D-4", "2", ""));
  });

  it("shows a blocker with one button and how long Cortex has waited", () => {
    const blocker: Decision = { ...decision, id: "D-9", kind: "blocker", tag: "manual-bake", blocking: false, recommended: null, question: "Raise the GitHub LFS budget", options: [{ id: "1", label: "Done, continue", detail: "" }] };
    render(<InputCentre decisions={[blocker]} reviews={[]} now={2 * 3_600_000} onAnswer={vi.fn(async () => null)} onAccept={vi.fn(async () => null)} onOpenTask={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Your input, 1 waiting" }));
    const card = screen.getByRole("listitem", { name: "Decision D-9" });
    expect(card).toHaveTextContent("Needs you");
    expect(card).toHaveTextContent("waiting 2h");
    expect(card).toHaveClass("is-aging");
    expect(screen.getByRole("button", { name: /Done, continue/ })).toBeInTheDocument();
    // a rule cannot do the step for the user (D-94, D-96 on 22 Nov)
    expect(card.querySelector(".dash-input-always")).toBeNull();
  });

  it("offers Always allow for a tagged decision, never for push", async () => {
    const onAnswer = vi.fn(async () => null);
    const tagged: Decision = { ...decision, id: "D-5", tag: "commit-local" };
    const push: Decision = { ...decision, id: "D-6", tag: "push" };
    render(<InputCentre decisions={[tagged, push]} reviews={[]} now={0} onAnswer={onAnswer} onAccept={vi.fn(async () => null)} onOpenTask={vi.fn()} rules={[{ tag: "route", option: "Freebuff", createdAt: 0 }]} onRemoveRule={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Your input, 2 waiting" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(screen.getByRole("checkbox", { name: /Always allow this \(commit-local\)/ }));
    fireEvent.click(screen.getAllByRole("button", { name: /More probes/ })[0]!);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith("D-5", "2", "", true));
    expect(screen.getByLabelText("Standing rules")).toHaveTextContent("route");
  });

  it("accepts a review and reports a refusal", async () => {
    const onAccept = vi.fn(async () => "task has critical warnings");
    render(<InputCentre decisions={[]} reviews={[review]} now={0} onAnswer={vi.fn(async () => null)} onAccept={onAccept} onOpenTask={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Your input, 1 waiting" }));
    fireEvent.click(screen.getByRole("button", { name: /Accept/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("critical warnings");
    expect(onAccept).toHaveBeenCalledWith(review);
  });
});

describe("plan steps in Your input", () => {
  it("lets the user answer a step or ask for a decision card", async () => {
    const onPlanReply = vi.fn(async () => null);
    render(<InputCentre decisions={[]} reviews={[]} now={0} onAnswer={vi.fn(async () => null)} onAccept={vi.fn(async () => null)} onOpenTask={vi.fn()} planSteps={["VFX fix route"]} onPlanReply={onPlanReply} />);
    fireEvent.click(screen.getByRole("button", { name: "Your input, 1 waiting" }));
    fireEvent.click(screen.getByRole("button", { name: "Make it a card" }));
    await waitFor(() => expect(onPlanReply).toHaveBeenCalledWith("VFX fix route", undefined));
    expect(await screen.findByRole("status")).toHaveTextContent("Asked Cortex for a decision card");
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Answer for: VFX fix route" }), { target: { value: "Go with A" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onPlanReply).toHaveBeenCalledWith("VFX fix route", "Go with A"));
  });
  it("hands one step or all of them back to Cortex to decide", async () => {
    const onPlanReply = vi.fn(async () => null);
    render(<InputCentre decisions={[]} reviews={[]} now={0} onAnswer={vi.fn(async () => null)} onAccept={vi.fn(async () => null)} onOpenTask={vi.fn()} planSteps={["VFX fix route", "Material route"]} onPlanReply={onPlanReply} />);
    fireEvent.click(screen.getByRole("button", { name: "Your input, 2 waiting" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Cortex decides" })[0]!);
    await waitFor(() => expect(onPlanReply).toHaveBeenCalledWith("VFX fix route", undefined, "decide"));
    fireEvent.click(screen.getByRole("button", { name: "Let Cortex decide all of these" }));
    await waitFor(() => expect(onPlanReply).toHaveBeenCalledWith("", undefined, "decide-all"));
  });
});

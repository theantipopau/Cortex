import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChatView } from "../ChatView";
import type { ChatMessage } from "../../api";

const at = new Date(2026, 11, 5, 14, 7).getTime();
const view = (messages: ChatMessage[], extra: { onOpenSummary?: () => void } = {}) => {
  const api = { chatRead: vi.fn(async () => ({ file: "s.jsonl", messages })), chatSend: vi.fn(async () => ({ sent: true })), clipboardWrite: vi.fn() };
  render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} {...extra} />);
  return api;
};

describe("Chat messages (3.1.6 chat v2)", () => {
  it("shows a compaction as one divider whose summary expands", async () => {
    view([{ role: "app", kind: "compact", text: "Context compacted", summary: "We fixed the shadow lock.", at }]);
    await act(async () => {});
    const btn = screen.getByRole("button", { name: /Context compacted at 14:07 · show summary/ });
    expect(screen.queryByText("We fixed the shadow lock.")).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByText("We fixed the shadow lock.")).toBeInTheDocument();
    expect(btn).toHaveAttribute("aria-expanded", "true");
  });

  it("Quote puts the message in the box as a quote and focuses it; Copy writes the original markdown", async () => {
    const onOpenSummary = vi.fn();
    const api = view([{ role: "cortex", text: "line **one**\nline two", at }], { onOpenSummary });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    const box = screen.getByRole("textbox", { name: "Message Cortex" }) as HTMLTextAreaElement;
    expect(box.value).toBe("> line **one**\n> line two\n\n");
    expect(document.activeElement).toBe(box);
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    expect(api.clipboardWrite).toHaveBeenCalledWith("line **one**\nline two");
    fireEvent.click(screen.getByRole("button", { name: "Open in summary" }));
    expect(onOpenSummary).toHaveBeenCalled();
  });
});

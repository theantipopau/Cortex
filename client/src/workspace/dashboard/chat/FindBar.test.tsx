import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChatView } from "../ChatView";
import type { ChatMessage } from "../../api";

const messages: ChatMessage[] = [
  { role: "user", text: "fix the shadow lock", at: 1 },
  { role: "cortex", text: "The **shadow** pass locks. Shadow maps wait on the lock.", at: 2 },
  { role: "cortex", text: "Done: shadow fixed, lock gone, SHADOW test passes.", at: 3 },
];

const setup = async () => {
  const api = { chatRead: vi.fn(async () => ({ file: "s.jsonl", messages })), chatSend: vi.fn(async () => ({ sent: true })), clipboardWrite: vi.fn() };
  render(<div><input aria-label="Elsewhere" /><ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} /></div>);
  await act(async () => {});
  return screen.getByRole("textbox", { name: "Message Cortex" }) as HTMLTextAreaElement;
};

describe("Find in chat (3.1.6 chat v2)", () => {
  it("Ctrl+F opens the bar only when focus is inside the chat, and never reaches the app's global shortcuts", async () => {
    const box = await setup();
    const global = vi.fn();
    window.addEventListener("keydown", global);
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Elsewhere" }), { key: "f", ctrlKey: true });
      expect(screen.queryByRole("search", { name: "Find in chat" })).toBeNull();
      global.mockClear();
      fireEvent.keyDown(box, { key: "f", ctrlKey: true });
      expect(screen.getByRole("search", { name: "Find in chat" })).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find in chat" }));
      expect(global).not.toHaveBeenCalled();
    } finally { window.removeEventListener("keydown", global); }
  });

  it("highlights and counts matches, steps with Enter and Shift+Enter, and Esc returns focus to the box", async () => {
    const box = await setup();
    fireEvent.keyDown(box, { key: "f", ctrlKey: true });
    const find = screen.getByRole("textbox", { name: "Find in chat" });
    fireEvent.change(find, { target: { value: "shadow" } });
    expect(document.querySelectorAll("mark.chat-find-hit")).toHaveLength(5);
    expect(screen.getByText("1 of 5")).toBeInTheDocument();
    fireEvent.keyDown(find, { key: "Enter" });
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    expect(document.querySelectorAll("mark.chat-find-hit")[1]).toHaveClass("is-current");
    fireEvent.keyDown(find, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(find, { key: "Enter", shiftKey: true });
    expect(screen.getByText("5 of 5")).toBeInTheDocument();
    fireEvent.change(find, { target: { value: "zebra" } });
    expect(screen.getByText("No matches")).toBeInTheDocument();
    fireEvent.keyDown(find, { key: "Escape" });
    expect(screen.queryByRole("search", { name: "Find in chat" })).toBeNull();
    expect(document.querySelectorAll("mark.chat-find-hit")).toHaveLength(0);
    expect(document.activeElement).toBe(box);
  });
});

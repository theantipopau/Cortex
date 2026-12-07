import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView } from "../ChatView";
import { atQuery, removeImage } from "./ChatInput";
import type { ChatMessage } from "../../api";

const base = () => ({
  chatRead: vi.fn(async () => ({ file: "s.jsonl", messages: [] as ChatMessage[] })),
  chatSend: vi.fn(async () => ({ sent: true })),
  clipboardWrite: vi.fn(),
  chatFiles: vi.fn(async (q: string) => (q.startsWith("sha") ? ["crates/example-gpu/src/shadow.rs", "docs/shadows.md"] : [])),
  chatPasteImage: vi.fn(async () => ({ path: ".cortex/captures/paste-1.png" })),
});

describe("Attachments and @files (3.1.6 chat v2)", () => {
  it("finds the @ word at the caret", () => {
    expect(atQuery("look at @sha", 12)).toEqual({ start: 8, query: "sha" });
    expect(atQuery("mail me@home", 12)).toBeNull();
    expect(atQuery("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("@sha then Enter inserts the project path", async () => {
    const api = base();
    render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} />);
    await act(async () => {});
    const box = screen.getByRole("textbox", { name: "Message Cortex" }) as HTMLTextAreaElement;
    await act(async () => { fireEvent.change(box, { target: { value: "check @sha", selectionStart: 10 } }); });
    await waitFor(() => expect(screen.getByRole("option", { name: /crates\/example-gpu\/src\/shadow.rs/ })).toBeInTheDocument());
    expect(api.chatFiles).toHaveBeenLastCalledWith("sha");
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(box.value).toBe("check crates/example-gpu/src/shadow.rs ");
    expect(api.chatSend).not.toHaveBeenCalled();
  });

  it("a pasted picture shows as a chip until sent; x removes the chip and its text", async () => {
    const api = base();
    render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} />);
    await act(async () => {});
    const box = screen.getByRole("textbox", { name: "Message Cortex" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "see" } });
    const file = new File([new Uint8Array([137, 80, 78, 71])], "a.png", { type: "image/png" });
    await act(async () => { fireEvent.paste(box, { clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] } }); });
    await waitFor(() => expect(box.value).toBe("see [image: .cortex/captures/paste-1.png] "));
    expect(screen.getByRole("img", { name: "paste-1.png" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove paste-1.png" }));
    expect(box.value).toBe("see ");
    expect(screen.queryByRole("img", { name: "paste-1.png" })).toBeNull();
  });

  it("removeImage takes out only that picture's text", () => {
    expect(removeImage("a [image: x.png] b [image: y.png] ", "x.png")).toBe("a b [image: y.png] ");
  });
});

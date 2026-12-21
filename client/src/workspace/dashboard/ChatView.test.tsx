import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView, groupRows, mergeMessages, slashPicks } from "./ChatView";
import type { ChatMessage, OverlayApi } from "../api";

const tool = (name: string): ChatMessage => ({ role: "tool", name, label: "x", result: null, error: false, at: null });

describe("Cortex chat", () => {
  it("folds consecutive tool calls into one row", () => {
    const rows = groupRows([{ role: "user", text: "hi", at: 1 }, tool("Read"), tool("Grep"), { role: "cortex", text: "done", at: 2 }, tool("Edit")]);
    expect(rows.map((r) => (r.kind === "tools" ? r.list.length : r.m.role))).toEqual(["user", 2, "cortex", 1]);
  });

  it("sends a message, shows it at once, and stops Cortex with Esc while busy", async () => {
    const chatSend = vi.fn(async () => ({ sent: true }));
    const ptyWrite = vi.fn(async () => undefined);
    const api = { chatRead: vi.fn(async () => ({ file: "s.jsonl", messages: [{ role: "cortex", text: "**ready**", at: 1 }] as ChatMessage[] })), chatSend, clipboardWrite: vi.fn(), ptyWrite };
    render(<ChatView api={api} active userName="Alex" busy engine="claude" paneId="p1" onTerminal={() => {}} />);
    await act(async () => {});
    expect(screen.getByText("ready").tagName).toBe("STRONG");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Cortex" }), { target: { value: "run the tests" } });
    await act(async () => { fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Cortex" }), { key: "Enter" }); });
    expect(chatSend).toHaveBeenCalledWith("run the tests");
    expect(screen.getByText("run the tests")).toBeInTheDocument();
    expect(screen.getByText("Queued, Cortex is busy")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop Cortex" }));
    expect(ptyWrite).toHaveBeenCalledWith("p1", "\x1b");
  });

  it("points to the CLI when Cortex is not on a Claude engine", () => {
    const onTerminal = vi.fn();
    render(<ChatView api={{ chatRead: vi.fn(async () => null), chatSend: vi.fn(), clipboardWrite: vi.fn() }} active userName="" engine="copilot" onTerminal={onTerminal} />);
    fireEvent.click(screen.getByRole("button", { name: /Open CLI/ }));
    expect(onTerminal).toHaveBeenCalled();
  });
});

describe("Cortex chat cards and input", () => {
  const base = () => ({ chatRead: vi.fn(async () => ({ file: "s.jsonl", messages: [] as ChatMessage[] })), chatSend: vi.fn(async () => ({ sent: true })), clipboardWrite: vi.fn() });

  it("shows a delegate call as a live job card that opens the job", async () => {
    const msgs: ChatMessage[] = [{ role: "tool", name: "delegate", label: "freebuff (edit): fix the shadow lock", result: '{"jobId":"ab12cd34","state":"queued"}', error: false, at: 1 }];
    const api = { ...base(), chatRead: vi.fn(async () => ({ file: "s.jsonl", messages: msgs })) };
    const onOpenJob = vi.fn();
    const jobs = [{ id: "ab12cd34", worker: "freebuff", task: "t", mode: "edit", state: "running", startedAt: Date.now() - 65_000, lastLine: "· cargo test", unrestricted: true }] as never[];
    render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} jobs={jobs} onOpenJob={onOpenJob} />);
    await act(async () => {});
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText("fix the shadow lock")).toBeInTheDocument();
    expect(screen.getByText("· cargo test")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open job ab12cd34" }));
    expect(onOpenJob).toHaveBeenCalledWith("ab12cd34");
  });

  it("answers an open decision from the chat", async () => {
    const onAnswer = vi.fn(async () => undefined);
    const d = { id: "D-7", question: "Start a 2-hour Autopilot run?", context: "", options: [{ id: "1", label: "Start run", detail: "" }, { id: "2", label: "Not now", detail: "" }], recommended: "1", blocking: false, state: "open", createdAt: 1 } as const;
    render(<ChatView api={base()} active userName="Alex" engine="claude" onTerminal={() => {}} decisions={[d as never]} onAnswer={onAnswer} />);
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Not now" })); });
    expect(onAnswer).toHaveBeenCalledWith("D-7", "2");
  });

  it("offers commands and skills after /, and brings back the last message with Up", async () => {
    const api = { ...base(), chatSkills: vi.fn(async () => [{ name: "tidy-docs", description: "Keep docs short" }]) };
    render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} />);
    await act(async () => {});
    const box = screen.getByRole("textbox", { name: "Message Cortex" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "/tid" } });
    expect(screen.getByRole("option", { name: /tidy-docs/ })).toBeInTheDocument();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("Use the tidy-docs skill: ");
    fireEvent.change(box, { target: { value: "run the tests" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(api.chatSend).toHaveBeenCalledWith("run the tests");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.value).toBe("run the tests");
  });

  it("lists /compact among the commands", () => {
    expect(slashPicks("/com", []).map((p) => p.name)).toEqual(["/compact"]);
    expect(slashPicks("hello /com", [])).toEqual([]);
  });

  it("puts skills whose name (or plugin part) starts with the text before ones that only contain it", () => {
    const skills = [{ name: "markdown-pdf" }, { name: "anthropic-skills:pdf" }, { name: "pdf-tools" }];
    expect(slashPicks("/pdf", skills).map((p) => p.name)).toEqual(["/anthropic-skills:pdf", "/pdf-tools", "/markdown-pdf"]);
  });

  // 3.2.1: the skill list was hard to find; a bare "/" (or the Skills button) lists every skill to scroll through.
  it("lists every skill for a bare slash and up to 20 matches while typing", () => {
    const skills = Array.from({ length: 40 }, (_, i) => ({ name: `s${i}` }));
    expect(slashPicks("/", skills)).toHaveLength(44);
    expect(slashPicks("/s", skills)).toHaveLength(20);
  });

  it("the Skills button opens the full list", async () => {
    const api = { chatSkills: async () => [{ name: "pdf", description: "Make PDFs" }] } as unknown as OverlayApi;
    render(<ChatView api={api} active busy={false} engine="claude" paneId="p" userName="" onTerminal={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Skills" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByRole("option", { name: /\/pdf/ })).toBeInTheDocument();
  });
});

// 3.1.6 chat v2: delivery states. The 2-minute timer starts only once the line is typed into the CLI.
describe("Cortex chat delivery states", () => {
  const setup = (read: () => ChatMessage[] = () => []) => {
    const handlers: Record<string, (p: unknown) => void> = {};
    const api = {
      chatRead: vi.fn(async () => ({ file: "s.jsonl", messages: read() })),
      chatSend: vi.fn(async () => ({ sent: true, id: `l${api.chatSend.mock.calls.length}` })),
      chatCancel: vi.fn(async () => ({ ok: true })),
      clipboardWrite: vi.fn(),
      on: ((ch: string, cb: (p: unknown) => void) => { handlers[ch] = cb; return () => { delete handlers[ch]; }; }) as OverlayApi["on"],
    };
    return { api, emit: (p: unknown) => act(() => handlers["chat:delivery"]?.(p)) };
  };
  const send = async (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Message Cortex" }), { target: { value: text } });
    await act(async () => { fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Cortex" }), { key: "Enter" }); });
  };

  it("a message queued behind a busy Cortex for 10 minutes never shows Not delivered yet, and can be cancelled", async () => {
    vi.useFakeTimers();
    try {
      const { api, emit } = setup();
      render(<ChatView api={api} active userName="Alex" busy engine="claude" onTerminal={() => {}} />);
      await act(async () => {});
      await send("check the build");
      emit({ id: "l1", state: "queued" });
      await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
      expect(screen.queryByText("Not delivered yet")).toBeNull();
      expect(screen.getByText("Queued, Cortex is busy")).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
      expect(api.chatCancel).toHaveBeenCalledWith("l1");
      expect(screen.queryByText("check the build")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("typed for 2 minutes without a transcript copy offers Resend and Discard", async () => {
    vi.useFakeTimers();
    try {
      const { api, emit } = setup();
      render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} />);
      await act(async () => {});
      await send("run the tests");
      emit({ id: "l1", state: "typed" });
      expect(screen.getByText("Sent")).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(119_000); });
      expect(screen.queryByText("Not delivered yet")).toBeNull();
      await act(async () => { vi.advanceTimersByTime(2_000); });
      expect(screen.getByText("Not delivered yet")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Discard" })).toHaveAttribute("title", "Already typed into the CLI; this only hides it");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend" })); });
      expect(api.chatSend).toHaveBeenCalledTimes(2);
      expect(api.chatSend).toHaveBeenLastCalledWith("run the tests");
      expect(screen.queryByText("Not delivered yet")).toBeNull();
      expect(screen.getByText("Queued, Cortex is busy")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("the transcript's copy turns the message into Delivered", async () => {
    vi.useFakeTimers();
    try {
      let msgs: ChatMessage[] = [];
      const { api, emit } = setup(() => msgs);
      render(<ChatView api={api} active userName="Alex" engine="claude" onTerminal={() => {}} />);
      await act(async () => {});
      await send("ship it");
      emit({ id: "l1", state: "typed" });
      msgs = [{ role: "user", text: "ship it", at: Date.now() }];
      await act(async () => { vi.advanceTimersByTime(2_600); });
      expect(screen.getAllByText("ship it")).toHaveLength(1);
      expect(screen.getByText(/^Delivered \d/)).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
      expect(screen.queryByText("Not delivered yet")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

// 3.2.2: the chat sends its last rev and gets back only what changed.
describe("ChatView reads", () => {
  const apiOf = (chatRead: (o?: { limit: number; since?: string | null }) => Promise<unknown>) => ({ chatRead: vi.fn(chatRead), chatSend: vi.fn(async () => ({ sent: true })), clipboardWrite: vi.fn() }) as unknown as Parameters<typeof ChatView>[0]["api"] & { chatRead: ReturnType<typeof vi.fn> };

  it("merges a patch by id: a changed message is replaced, a new one goes last", () => {
    const a: ChatMessage = { id: 1, role: "user", text: "hi", at: 1 };
    const tool: ChatMessage = { id: 2, role: "tool", name: "Read", label: "a", result: null, error: false, at: 2 };
    const old = [a, tool];
    expect(mergeMessages(old, [])).toBe(old);
    const next = mergeMessages(old, [{ ...tool, result: "ok" } as ChatMessage, { id: 3, role: "cortex", text: "done", at: 3 }]);
    expect(next.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(next[0]).toBe(a);
    expect((next[1] as { result: string }).result).toBe("ok");
  });

  it("loads earlier messages with a higher limit", async () => {
    const api = apiOf(async (o) => (o!.limit > 200
      ? { file: "s", rev: "e:1", patch: false, more: false, messages: [{ id: 1, role: "user", text: "the oldest", at: 1 }, { id: 2, role: "cortex", text: "newest", at: 2 }] }
      : { file: "s", rev: "e:1", patch: !!o!.since, more: true, messages: o!.since ? [] : [{ id: 2, role: "cortex", text: "newest", at: 2 }] }));
    render(<ChatView api={api} active userName="" engine="claude" onTerminal={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load earlier messages" }));
    expect(await screen.findByText("the oldest")).toBeInTheDocument();
    expect(api.chatRead).toHaveBeenLastCalledWith({ limit: 400, since: null });
    expect(screen.queryByRole("button", { name: "Load earlier messages" })).not.toBeInTheDocument();
  });

  it("groups a bare slash by recent, project, personal and plugin", () => {
    const skills = [{ name: "tool:go", source: "tool" }, { name: "mine", source: "Personal" }, { name: "local", source: "Project" }, { name: "used", source: "tool" }];
    expect(slashPicks("/", skills, ["used", "gone"]).slice(4).map((p) => [p.group, p.name])).toEqual([["Recent", "/used"], ["Project", "/local"], ["Personal", "/mine"], ["tool", "/tool:go"]]);
  });
});

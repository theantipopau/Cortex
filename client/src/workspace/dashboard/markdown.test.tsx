import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./ChatView";

describe("chat markdown", () => {
  it("renders lists, code, bold and tables as elements and never injects HTML", () => {
    const html = renderToStaticMarkup(<Markdown text={"Run ended.\n\n- **Validators:** passed\n- `job a1` done\n\n```\nnpm test\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror=alert(1)>"} />);
    expect(html).toContain("<ul><li><strong>Validators:</strong> passed</li><li><code>job a1</code> done</li></ul>");
    expect(html).toContain("<pre><code>npm test</code></pre>");
    expect(html).toContain("<th>A</th>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  // 29 Nov: fenced code shows its language and a Copy button that copies the block.
  it("labels fenced code and copies it", () => {
    const onCopy = vi.fn();
    render(<Markdown text={"```ts\nconst a = 1;\n```"} onCopy={onCopy} />);
    expect(screen.getByText("ts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(onCopy).toHaveBeenCalledWith("const a = 1;");
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  // 3.1.6 chat v2: links open only on a click, http(s) only; backticked project paths open through the app.
  it("opens http(s) links on click, bare URLs too, and shows javascript: and file: links as plain text", () => {
    const onOpenUrl = vi.fn(); const onOpenPath = vi.fn();
    render(<Markdown text={"See [the docs](https://example.com/docs), https://example.com/x. Not [this](javascript:alert(1)) or [that](file:///C:/Windows/win.ini). Open `src/main.rs`, not `job a1`."} onOpenUrl={onOpenUrl} onOpenPath={onOpenPath} />);
    expect(onOpenUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "the docs" }));
    expect(onOpenUrl).toHaveBeenLastCalledWith("https://example.com/docs");
    fireEvent.click(screen.getByRole("link", { name: "https://example.com/x" }));
    expect(onOpenUrl).toHaveBeenLastCalledWith("https://example.com/x");
    expect(screen.queryByRole("link", { name: "this" })).toBeNull();
    expect(screen.queryByRole("link", { name: "that" })).toBeNull();
    expect(screen.getByText("this").tagName).toBe("SPAN");
    expect(screen.getAllByRole("link")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Open src/main.rs" }));
    expect(onOpenPath).toHaveBeenCalledWith("src/main.rs");
    expect(screen.queryByRole("button", { name: "Open job a1" })).toBeNull();
    expect(onOpenUrl).toHaveBeenCalledTimes(2);
  });
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { highlightCode } from "./highlight";

// 29 Nov: chat code and diffs colour keywords, strings, numbers and comments, never injecting HTML.
describe("highlight", () => {
  it("colours tokens and escapes everything else", () => {
    const html = renderToStaticMarkup(<code>{highlightCode('const a = "<b>" + 42; // note\nreturn a')}</code>);
    expect(html).toBe('<code><span class="hl-kw">const</span> a = <span class="hl-str">&quot;&lt;b&gt;&quot;</span> + <span class="hl-num">42</span>; <span class="hl-com">// note</span>\n<span class="hl-kw">return</span> a</code>');
  });

  it("leaves plain text alone", () => {
    expect(renderToStaticMarkup(<code>{highlightCode("npm test")}</code>)).toBe("<code>npm test</code>");
  });
});

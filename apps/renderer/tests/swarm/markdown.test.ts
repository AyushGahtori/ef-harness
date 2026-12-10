import DOMPurify from "dompurify";
import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  inlineToHtml,
  markdownToHtml,
  renderBoardMarkdown,
  sanitizeMarkdownHtml,
} from "../../src/swarm/panel/markdown.js";

describe("board markdown: escaping comes first", () => {
  it("escapes every character that could open a tag or an attribute", () => {
    expect(escapeHtml(`<a href='x'>&</a>"`)).toBe("&lt;a href=&#39;x&#39;&gt;&amp;&lt;/a&gt;&quot;");
  });

  it("raw HTML in a post is shown as text, never as a tag", () => {
    const html = markdownToHtml("<img src=x onerror=alert(1)>");
    expect(html).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
    expect(html).not.toContain("<img");
  });

  it("a markdown link is not turned into an anchor, so javascript: links cannot be formed", () => {
    const html = markdownToHtml("[click](javascript:alert(1))");
    expect(html).toBe("<p>[click](javascript:alert(1))</p>");
    expect(html).not.toContain("<a");
  });

  it("a script tag from an agent is inert text", () => {
    const html = renderBoardMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("board markdown: the formatting it supports", () => {
  it("bold and italic", () => {
    expect(inlineToHtml("**bold** and *it*")).toBe("<strong>bold</strong> and <em>it</em>");
  });

  it("inline code becomes a chip and its contents are not formatted", () => {
    expect(inlineToHtml("use `routes.ts` now")).toBe('use <code class="swarm-code">routes.ts</code> now');
    expect(inlineToHtml("`**x**`")).toBe('<code class="swarm-code">**x**</code>');
  });

  it("paragraphs join their lines into one paragraph", () => {
    expect(markdownToHtml("line one\nline two")).toBe("<p>line one line two</p>");
  });

  it("bullets become a list", () => {
    expect(markdownToHtml("- one\n- two")).toBe("<ul><li>one</li><li>two</li></ul>");
  });

  it("a heading becomes an h4 and the paragraph after it stays a paragraph", () => {
    expect(markdownToHtml("## Plan\nbody")).toBe("<h4>Plan</h4><p>body</p>");
  });

  it("a fenced block is escaped and kept whole", () => {
    expect(markdownToHtml("```\n<b>x</b>\n```")).toBe("<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>");
  });

  it("an unterminated fence is closed at the end of the post", () => {
    expect(markdownToHtml("```\nopen")).toBe("<pre><code>open</code></pre>");
  });

  it("formats a real board post", () => {
    expect(renderBoardMarkdown("Write the **gateway** spec. Use `routes.ts` as the anchor.")).toBe(
      '<p>Write the <strong>gateway</strong> spec. Use <code class="swarm-code">routes.ts</code> as the anchor.</p>',
    );
  });
});

describe("board markdown: the DOM sanitizer", () => {
  it("without a DOM, the escaped output is returned unchanged, and it is already safe", () => {
    if (DOMPurify.isSupported) return;
    const html = markdownToHtml("**a** <b>b</b>");
    expect(sanitizeMarkdownHtml(html)).toBe(html);
    expect(html).not.toContain("<b>b</b>");
  });
});

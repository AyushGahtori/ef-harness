import DOMPurify from "dompurify";

/**
 * Board bodies are markdown from agents. Two layers keep them safe:
 *  1. `markdownToHtml` escapes every character of the source before it adds any tag, so the output contains
 *     only the tags this function writes (no links, images, or raw HTML).
 *  2. `sanitizeMarkdownHtml` runs DOMPurify with an allow-list when a DOM exists. Without a DOM (tests, SSR)
 *     the output of step 1 is returned, which is already safe by construction.
 */

const ALLOWED_TAGS = ["p", "br", "strong", "em", "code", "pre", "ul", "li", "h4"];
const ALLOWED_ATTR = ["class"];

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Inline code chips, bold and italic. Code spans are cut out first so their contents are never formatted. */
export function inlineToHtml(text: string): string {
  const parts = text.split("`");
  return parts
    .map((part, index) => {
      const escaped = escapeHtml(part);
      if (index % 2 === 1) return `<code class="swarm-code">${escaped}</code>`;
      return escaped
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    })
    .join("");
}

export function markdownToHtml(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let code: string[] | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length > 0) blocks.push(`<p>${inlineToHtml(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = (): void => {
    if (list.length > 0) blocks.push(`<ul>${list.map((item) => `<li>${inlineToHtml(item)}</li>`).join("")}</ul>`);
    list = [];
  };

  for (const line of lines) {
    if (line.startsWith("```")) {
      if (code === null) {
        flushParagraph();
        flushList();
        code = [];
      } else {
        blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet !== null) {
      flushParagraph();
      list.push(bullet[1] ?? "");
      continue;
    }
    if (line.trim().length === 0) {
      flushParagraph();
      flushList();
      continue;
    }
    flushList();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading !== null) {
      flushParagraph();
      blocks.push(`<h4>${inlineToHtml(heading[1] ?? "")}</h4>`);
      continue;
    }
    paragraph.push(line.trim());
  }
  if (code !== null) blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flushParagraph();
  flushList();
  return blocks.join("");
}

/** DOMPurify when a DOM is present. Without one, `isSupported` is false and the escaped output is returned as is. */
export function sanitizeMarkdownHtml(html: string): string {
  if (!DOMPurify.isSupported) return html;
  return DOMPurify.sanitize(html, { ALLOWED_TAGS, ALLOWED_ATTR });
}

/** The full path a board post takes to the DOM. */
export function renderBoardMarkdown(source: string): string {
  return sanitizeMarkdownHtml(markdownToHtml(source));
}

/**
 * A page that nothing in the app leads to is a page nobody finds: a shop whose front page does not mention its order
 * page. Read off the code, because a signed-out visitor sees no menu behind the sign-in.
 */
import fs from "node:fs";
import path from "node:path";

/** Reached from an e-mail or another site, not from a page of the app. */
const FROM_OUTSIDE = /reset|verif|confirm|invit|callback|unsubscribe|activate|webhook/i;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function sources(root: string): { readonly file: string; readonly text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!/^(?:node_modules|dist|build|out|coverage|tests?|e2e|scripts|__tests__|test-env|\..*)$/.test(entry.name)) walk(file);
      } else if (/\.(?:[cm]?[jt]sx?|html|vue|svelte)$/.test(entry.name) && !/\.(?:test|spec|d|config)\.[cm]?[jt]sx?$/.test(entry.name)) {
        out.push({ file, text: fs.readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") });
      }
    }
  };
  walk("");
  return out;
}

/** The file that draws the page: `pages/order.tsx`, `app/order/page.tsx`, `order.html`. */
function isOwnFile(file: string, address: string): boolean {
  const name = escape(address.replace(/^#?\/+|\/+$/g, ""));
  return name !== "" && new RegExp(`(?:^|/)(?:(?:pages|app|routes|views|screens)/(?:\\([^/]*\\)/)*${name}(?:/(?:page|index|\\+page))?|${name})\\.(?:[cm]?[jt]sx?|html|vue|svelte)$`, "i").test(file);
}

/** Where a page is declared, not led to: a route table, a `<Route>`, a server route, a test of the address. */
function inPageTable(quoted: string): RegExp {
  return new RegExp(
    `<Route\\b[^>]*?\\bpath=\\{?\\s*${quoted}|\\.(?:get|all|use|route)\\(\\s*${quoted}|(?:\\bcase\\s+|[=!]==?\\s*)${quoted}|${quoted}\\s*:\\s*(?:\\(\\s*\\)\\s*=>\\s*)?<?[A-Z]|\\bpath\\s*:\\s*${quoted}\\s*,\\s*(?:component|element|page|render)\\b`,
    "g",
  );
}

/** The pages in `routes` no link, button or redirect in the code leads to. The front page is where people start. */
export function pagesNobodyFinds(root: string, routes: readonly string[]): string[] {
  const files = sources(root);
  const text = files.map((source) => source.text).join("\n");
  // Links put together while running: `href={item.path}`, `pushState`, `{ order: "/order" }`. One mention is then enough.
  const computed = /\b(?:href|to)=\{(?!\s*["'`])|\b(?:pushState|replaceState)\(|[\w$]["']?\s*:\s*["'`]#?\/[\w-]/.test(text);
  return routes.filter((route) => {
    const address = route.replace(/^\/#/, "#").replace(/[?].*$/, "");
    if (address === "/" || address === "#/" || FROM_OUTSIDE.test(address)) return false;
    const quoted = `["'\`]${escape(address)}/?(?:[?#][^"'\`]*)?["'\`]`;
    const led = new RegExp(`(?:\\b(?:href|to|action|location|redirect(?:To)?)["']?\\s*[=:]\\s*\\{?\\s*|\\b(?:navigate|push|replace|assign|open|redirect|go(?:To)?|setRoute|setPage)\\(\\s*(?:\\d+\\s*,\\s*)?)${quoted}`, "i");
    if (led.test(text)) return false;
    if (!computed) return true;
    const mention = new RegExp(quoted);
    return !files.some((source) => !isOwnFile(source.file, address) && mention.test(source.text.replace(inPageTable(quoted), "")));
  });
}

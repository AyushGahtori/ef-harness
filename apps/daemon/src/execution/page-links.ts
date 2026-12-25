/**
 * A page that nothing in the app leads to is a page nobody finds: a shop whose front page does not mention its order
 * page. Read off the code, because a signed-out visitor sees no menu behind the sign-in.
 */
import fs from "node:fs";
import path from "node:path";

/** Reached from an e-mail or another site, not from a page of the app. */
const FROM_OUTSIDE = /reset|verif|confirm|invit|callback|unsubscribe|activate|webhook/i;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function sources(root: string): string[] {
  const out: string[] = [];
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
        out.push(fs.readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
      }
    }
  };
  walk("");
  return out;
}

/** The pages in `routes` no link, button or redirect in the code leads to. The front page is where people start. */
export function pagesNobodyFinds(root: string, routes: readonly string[]): string[] {
  const text = sources(root).join("\n");
  // `items.map((item) => <a href={item.path}>)`: the addresses stand in a list, away from the link.
  const listed = /\b(?:href|to)=\{(?!\s*["'`])/.test(text);
  return routes.filter((route) => {
    const address = route.replace(/^\/#/, "#").replace(/[?].*$/, "");
    if (address === "/" || address === "#/" || FROM_OUTSIDE.test(address)) return false;
    const quoted = `["'\`]${escape(address)}/?(?:[?#][^"'\`]*)?["'\`]`;
    const led = new RegExp(`(?:\\b(?:href|to|action|location|redirect(?:To)?)["']?\\s*[=:]\\s*\\{?\\s*|\\b(?:navigate|push|replace|assign|open|redirect|go(?:To)?|setRoute|setPage)\\(\\s*(?:\\d+\\s*,\\s*)?)${quoted}`, "i");
    if (led.test(text)) return false;
    return !(listed && [...text.matchAll(new RegExp(quoted, "g"))].length > 1);
  });
}

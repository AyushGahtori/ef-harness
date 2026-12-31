import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../paths.js";

const NOT_SHIPPED = new Set(["node_modules", "dist", "dist-bundle", "coverage", "tests", "test", "__tests__"]);

/** Every place in shipped source that breaks what the owner decided about Antigravity (scripts/antigravity-rules.json). */
export function antigravityRuleBreaks(root: string = repoRoot()): string[] {
  const rules = (
    JSON.parse(fs.readFileSync(path.join(repoRoot(), "scripts", "antigravity-rules.json"), "utf8")) as {
      forbidden: { pattern: string; why: string }[];
    }
  ).forbidden.map((rule) => ({ found: new RegExp(rule.pattern, "i"), why: rule.why }));
  const breaks: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!NOT_SHIPPED.has(entry.name)) walk(full);
      } else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const rule of rules) if (rule.found.test(text)) breaks.push(`${path.relative(root, full).replaceAll("\\", "/")}: ${rule.why}`);
      }
    }
  };
  for (const folder of ["packages", "apps"]) walk(path.join(root, folder));
  return breaks;
}

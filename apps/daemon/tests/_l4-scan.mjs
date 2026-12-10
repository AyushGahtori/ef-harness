import fs from "node:fs";
import path from "node:path";

const root = path.resolve("apps/daemon/tests");
function walk(d, acc = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith(".test.ts") && !e.name.includes(".system.") && !e.name.includes(".release.")) acc.push(p);
  }
  return acc;
}
const files = walk(root);
const re = /import\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
const counts = new Map();
const byFile = [];
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  const specs = [];
  for (const m of text.matchAll(re)) {
    const isType = Boolean(m[1]);
    const spec = m[3];
    const bare = spec.startsWith("@ef-harness/") && !spec.slice("@ef-harness/".length).includes("/");
    const barrel = spec.endsWith("/index.js") || spec.endsWith("/index.ts");
    if (!bare && !barrel) continue;
    const key = (isType ? "type:" : "value:") + spec;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!isType) specs.push(spec);
  }
  if (specs.length) byFile.push(path.relative(root, f).replaceAll("\\", "/") + " :: " + [...new Set(specs)].join(", "));
}
console.log("FAST FILES", files.length);
console.log("--- counts ---");
for (const [k, v] of [...counts.entries()].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(3), k);
console.log("--- files ---");
console.log(byFile.join("\n"));

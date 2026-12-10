import fs from "node:fs";
import path from "node:path";

const root = path.resolve("apps/daemon/tests");
const LEAF = {
  tempDir: "temp.js",
  uniquePipe: "temp.js",
  cleanupTempDirs: "temp.js",
  trackedTempDirs: "temp.js",
  useTestClock: "clock.js",
  DEFAULT_CLOCK_START: "clock.js",
};

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith(".test.ts") && !entry.name.includes(".system.") && !entry.name.includes(".release.")) acc.push(full);
  }
  return acc;
}

const importRe = /import\s+\{([^}]+)\}\s+from\s+"@ef-harness\/test-kit";/g;
let files = 0;
for (const file of walk(root)) {
  const original = fs.readFileSync(file, "utf8");
  if (!original.includes('"@ef-harness/test-kit"')) continue;
  const next = original.replace(importRe, (_full, inner) => {
    const groups = new Map();
    for (const part of inner.split(",").map((item) => item.trim()).filter(Boolean)) {
      const name = part.replace(/\s+as\s+\S+$/, "").replace(/^type\s+/, "");
      const leaf = LEAF[name];
      if (!leaf) throw new Error(`${file}: unknown test-kit export ${part}`);
      const list = groups.get(leaf) ?? [];
      list.push(part);
      groups.set(leaf, list);
    }
    return [...groups.entries()]
      .map(([leaf, specs]) => `import { ${specs.join(", ")} } from "@ef-harness/test-kit/${leaf}";`)
      .join("\n");
  });
  if (next === original) throw new Error(`${file}: test-kit import was not rewritten`);
  fs.writeFileSync(file, next);
  files += 1;
  console.log(path.relative(root, file));
}
console.log("rewrote", files);

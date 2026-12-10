import fs from "node:fs";
import path from "node:path";

const repo = process.cwd();
const pkgRoot = {
  "@ef-harness/db": "packages/db/src/index.ts",
  "@ef-harness/test-kit": "packages/test-kit/src/index.ts",
  "@ef-harness/providers": "packages/providers/src/index.ts",
  "@ef-harness/shared-contracts": "packages/shared-contracts/src/index.ts",
  "@ef-harness/discovery": "packages/discovery/src/index.ts",
  "@ef-harness/sandbox": "packages/sandbox/src/index.ts",
  "@ef-harness/ipc": "packages/ipc/src/index.ts",
  "@ef-harness/governor": "packages/governor/src/index.ts",
  "@ef-harness/portability": "packages/portability/src/index.ts",
  "@ef-harness/planner": "packages/planner/src/index.ts",
  "@ef-harness/research-engine": "packages/research-engine/src/index.ts",
};

function resolveFile(fromFile, spec) {
  if (spec.startsWith(".")) {
    const base = path.resolve(path.dirname(fromFile), spec);
    const cands = [base, base + ".ts", base + ".tsx", base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")];
    for (const c of cands) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    return null;
  }
  return null;
}

function parseExports(file, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs) || !fs.existsSync(abs)) return new Map();
  seen.add(abs);
  const text = fs.readFileSync(abs, "utf8");
  const map = new Map();
  const reExport = /export\s+(type\s+)?\{([^}]+)\}\s+from\s+["']([^"']+)["']/g;
  for (const m of text.matchAll(reExport)) {
    const isType = Boolean(m[1]);
    const spec = m[3];
    const names = m[2].split(",").map((s) => s.trim()).filter(Boolean);
    const target = resolveFile(abs, spec);
    for (const raw of names) {
      const parts = raw.split(/\s+as\s+/);
      const local = (parts[1] ?? parts[0]).replace(/^type\s+/, "");
      const imported = parts[0].replace(/^type\s+/, "");
      if (!target) {
        map.set(local, { file: spec, via: "unresolved", typeOnly: isType });
        continue;
      }
      if (path.basename(target).startsWith("index.")) {
        const nested = parseExports(target, seen);
        const hit = nested.get(imported);
        map.set(local, hit ?? { file: path.relative(repo, target), via: "index-missing", typeOnly: isType });
      } else {
        map.set(local, { file: path.relative(repo, target).replaceAll("\\", "/"), via: "leaf", typeOnly: isType || raw.startsWith("type ") });
      }
    }
  }
  const star = /export\s+\*\s+from\s+["']([^"']+)["']/g;
  for (const m of text.matchAll(star)) {
    const target = resolveFile(abs, m[1]);
    if (!target) continue;
    const nested = parseExports(target, seen);
    for (const [k, v] of nested) if (!map.has(k)) map.set(k, v);
  }
  return map;
}

const testsDir = path.join(repo, "apps/daemon/tests");
function walk(d, acc = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith(".test.ts") && !e.name.includes(".system.") && !e.name.includes(".release.")) acc.push(p);
  }
  return acc;
}

const caches = new Map();
function exportsOf(pkg) {
  if (!caches.has(pkg)) caches.set(pkg, parseExports(path.join(repo, pkgRoot[pkg])));
  return caches.get(pkg);
}

const re = /import\s+(type\s+)?\{([^}]+)\}\s+from\s+["'](@ef-harness\/[^"']+)["']/g;
const missing = [];
const used = new Map();
for (const f of walk(testsDir)) {
  const text = fs.readFileSync(f, "utf8");
  for (const m of text.matchAll(re)) {
    const spec = m[3];
    if (spec.split("/").length > 2) continue;
    if (!pkgRoot[spec]) {
      missing.push("NO PKG " + spec);
      continue;
    }
    const names = m[2].split(",").map((s) => s.trim()).filter(Boolean);
    const table = exportsOf(spec);
    for (const raw of names) {
      const parts = raw.split(/\s+as\s+/);
      const imported = parts[0].replace(/^type\s+/, "");
      const hit = table.get(imported);
      const key = spec + " :: " + imported;
      if (!hit) missing.push(path.relative(testsDir, f) + " missing " + key);
      else used.set(key, hit.file + (hit.typeOnly ? " [type]" : ""));
    }
  }
}
console.log("--- symbol -> leaf ---");
for (const [k, v] of [...used.entries()].sort()) console.log(k, "=>", v);
console.log("--- missing ---");
console.log(missing.join("\n") || "(none)");
console.log("--- barrel file counts ---");
function countFiles(entry) {
  const seen = new Set();
  function rec(file) {
    const abs = path.resolve(file);
    if (seen.has(abs) || !fs.existsSync(abs)) return;
    seen.add(abs);
    const text = fs.readFileSync(abs, "utf8");
    const imp = /from\s+["'](\.[^"']+)["']/g;
    for (const m of text.matchAll(imp)) {
      const t = resolveFile(abs, m[1]);
      if (t) rec(t);
    }
  }
  rec(entry);
  return seen.size;
}
for (const [pkg, rel] of Object.entries(pkgRoot)) {
  console.log(String(countFiles(path.join(repo, rel))).padStart(5), pkg);
}

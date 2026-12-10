import fs from "node:fs";
import path from "node:path";

const repo = process.cwd();
const apply = process.argv.includes("--apply");
const pkgRoot = {
  "@ef-harness/db": "packages/db/src/index.ts",
  "@ef-harness/providers": "packages/providers/src/index.ts",
  "@ef-harness/shared-contracts": "packages/shared-contracts/src/index.ts",
  "@ef-harness/discovery": "packages/discovery/src/index.ts",
  "@ef-harness/sandbox": "packages/sandbox/src/index.ts",
  "@ef-harness/ipc": "packages/ipc/src/index.ts",
  "@ef-harness/governor": "packages/governor/src/index.ts",
  "@ef-harness/portability": "packages/portability/src/index.ts",
  "@ef-harness/planner": "packages/planner/src/index.ts",
  "@ef-harness/research-engine": "packages/research-engine/src/index.ts",
  "@ef-harness/worker-loop": "packages/worker-loop/src/index.ts",
  "@ef-harness/integrator": "packages/integrator/src/index.ts",
  "@ef-harness/runtime-adapters": "packages/runtime-adapters/src/index.ts",
  "@ef-harness/brownfield": "packages/brownfield/src/index.ts",
  "@ef-harness/completeness-gate": "packages/completeness-gate/src/index.ts",
  "@ef-harness/verifier": "packages/verifier/src/index.ts",
  "@ef-harness/git-engine": "packages/git-engine/src/index.ts",
  "@ef-harness/ship-deploy": "packages/ship-deploy/src/index.ts",
  "@ef-harness/steering": "packages/steering/src/index.ts",
  "@ef-harness/spec-expansion": "packages/spec-expansion/src/index.ts",
};

function resolveFile(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")];
  for (const cand of cands) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  return null;
}

function parseExports(file, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs) || !fs.existsSync(abs)) return new Map();
  seen.add(abs);
  const text = fs.readFileSync(abs, "utf8");
  const map = new Map();
  for (const match of text.matchAll(/export\s+(?:(type|interface|class|const|function|enum)\s+|async\s+function\s+)(\w+)/g)) {
    const kind = match[1] ?? "function";
    map.set(match[2], { file: abs, namespace: false, typeOnly: kind === "type" || kind === "interface" });
  }
  const namespaceImports = new Map();
  for (const match of text.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveFile(abs, match[2]);
    if (target) namespaceImports.set(match[1], target);
  }
  for (const match of text.matchAll(/export\s+\{([^}]+)\}(?!\s+from)/g)) {
    for (const raw of match[1].split(",").map((item) => item.trim()).filter(Boolean)) {
      const parts = raw.split(/\s+as\s+/);
      const imported = parts[0].replace(/^type\s+/, "");
      const local = (parts[1] ?? imported).replace(/^type\s+/, "");
      if (namespaceImports.has(imported)) {
        map.set(local, { file: namespaceImports.get(imported), namespace: true, typeOnly: false });
      }
    }
  }
  const reExport = /export\s+(type\s+)?\{([^}]+)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of text.matchAll(reExport)) {
    const isType = Boolean(match[1]);
    const target = resolveFile(abs, match[3]);
    for (const raw of match[2].split(",").map((item) => item.trim()).filter(Boolean)) {
      const parts = raw.split(/\s+as\s+/);
      const local = (parts[1] ?? parts[0]).replace(/^type\s+/, "");
      const imported = parts[0].replace(/^type\s+/, "");
      const typeOnly = isType || raw.startsWith("type ");
      if (!target) {
        map.set(local, { spec: match[3], namespace: false, typeOnly });
        continue;
      }
      if (path.basename(target).startsWith("index.")) {
        const nested = parseExports(target, seen);
        map.set(local, nested.get(imported) ?? { file: target, namespace: false, typeOnly });
      } else {
        map.set(local, { file: target, namespace: false, typeOnly });
      }
    }
  }
  for (const match of text.matchAll(/export\s+\*\s+as\s+(\w+)\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveFile(abs, match[2]);
    map.set(match[1], { file: target ?? match[2], namespace: true, typeOnly: false });
  }
  for (const match of text.matchAll(/export\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveFile(abs, match[1]);
    if (!target) continue;
    for (const [name, value] of parseExports(target, seen)) if (!map.has(name)) map.set(name, value);
  }
  return map;
}

const tables = new Map();
function tableFor(pkg) {
  if (!tables.has(pkg)) tables.set(pkg, parseExports(path.join(repo, pkgRoot[pkg])));
  return tables.get(pkg);
}

function specifier(pkg, hit) {
  if (!hit?.file || typeof hit.file !== "string" || !hit.file.endsWith(".ts")) return null;
  const entry = path.join(repo, pkgRoot[pkg]);
  if (path.resolve(hit.file) === path.resolve(entry)) return null;
  const src = path.join(repo, path.dirname(pkgRoot[pkg]));
  let rel = path.relative(src, hit.file).replaceAll("\\", "/");
  if (rel.endsWith(".ts")) rel = rel.slice(0, -3);
  return `${pkg}/${rel}.js`;
}

function walkTests(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTests(full, acc);
    else if (entry.name.endsWith(".test.ts") && !entry.name.includes(".system.") && !entry.name.includes(".release.")) acc.push(full);
  }
  return acc;
}

const importRe = /import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];/g;
function namedImports(clause) {
  const trimmed = clause.trim();
  if (trimmed.startsWith("type ")) return { typeOnly: true, names: namesOf(trimmed.slice(5)) };
  return { typeOnly: false, names: namesOf(trimmed) };
}
function namesOf(clause) {
  const match = clause.match(/\{([^}]*)\}/);
  if (!match) return [];
  return match[1].split(",").map((item) => item.trim()).filter(Boolean).map((raw) => {
    const typeOnly = raw.startsWith("type ");
    const body = typeOnly ? raw.slice(5) : raw;
    const parts = body.split(/\s+as\s+/);
    return { imported: parts[0], local: parts[1] ?? parts[0], typeOnly, raw };
  });
}

const closure = new Set();
function visit(file) {
  const abs = path.resolve(file);
  if (closure.has(abs) || !fs.existsSync(abs)) return;
  if (!abs.replaceAll("\\", "/").includes("/apps/daemon/")) return;
  closure.add(abs);
  const text = fs.readFileSync(abs, "utf8");
  for (const match of text.matchAll(importRe)) {
    const clause = match[1].trim();
    const spec = match[2];
    if (!spec.startsWith(".")) continue;
    if (clause.startsWith("type ") || clause.startsWith("{") && !clause.includes(",") && clause.includes("type ")) {
      // still follow mixed value imports; pure type imports are erased
    }
    const pureType = clause.startsWith("type ");
    if (pureType) continue;
    const target = resolveFile(abs, spec);
    if (target) visit(target);
  }
}
for (const test of walkTests(path.join(repo, "apps/daemon/tests"))) visit(test);

const unresolved = [];
let touched = 0;
for (const file of closure) {
  if (!file.replaceAll("\\", "/").includes("/apps/daemon/src/")) continue;
  const original = fs.readFileSync(file, "utf8");
  let changed = false;
  const next = original.replace(importRe, (full, clause, spec) => {
    if (!Object.prototype.hasOwnProperty.call(pkgRoot, spec)) return full;
    const parsed = namedImports(clause);
    if (parsed.names.length === 0) return full;
    const groups = new Map();
    for (const name of parsed.names) {
      const hit = tableFor(spec).get(name.imported);
      const leaf = specifier(spec, hit);
      if (!leaf) {
        unresolved.push(`${path.relative(repo, file)} :: ${spec} :: ${name.imported}`);
        return full;
      }
      const key = hit.namespace ? `${leaf}#ns` : leaf;
      const list = groups.get(key) ?? [];
      list.push({ ...name, namespace: Boolean(hit.namespace), leaf });
      groups.set(key, list);
    }
    changed = true;
    return [...groups.entries()].map(([, names]) => {
      const leaf = names[0].leaf;
      if (names[0].namespace) {
        return names.map((name) => `import * as ${name.local} from "${leaf}";`).join("\n");
      }
      const onlyTypes = parsed.typeOnly || names.every((name) => name.typeOnly);
      const body = names.map((name) => {
        const alias = name.local === name.imported ? name.imported : `${name.imported} as ${name.local}`;
        return !onlyTypes && name.typeOnly ? `type ${alias}` : alias;
      }).join(", ");
      const keyword = onlyTypes ? "import type" : "import";
      return `${keyword} { ${body} } from "${leaf}";`;
    }).join("\n");
  });
  if (!changed || next === original) continue;
  touched += 1;
  console.log(path.relative(repo, file).replaceAll("\\", "/"));
  if (apply) fs.writeFileSync(file, next);
}
console.log(apply ? "applied" : "dry-run", touched, "files");
console.log("--- unresolved", unresolved.length);
for (const row of unresolved) console.log(row);

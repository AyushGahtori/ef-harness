#!/usr/bin/env node
// Coverage map (plan section 5): counts `// covers: AREA-…` tags in test files against the required behaviours.
//   node scripts/test-kit/coverage-map.mjs
// A behaviour is one distinct `// covers:` line (text after the id). Exits 1 if any area is short.
// Static only: it reads tags and counts it() titles, it does not run tests.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, extractTests, isTestFile, listRepoFiles } from "./lib.mjs";

// Required behaviours per area, from plan section 5 (the semicolon-separated items in its table).
// `lineMin` is the v8 line-coverage minimum, enforced by pnpm test:coverage, shown here for reference.
export const REQUIREMENTS = {
  "AREA-BOOT": { required: 5, lineMin: 80 },
  "AREA-RPC": { required: 3, lineMin: 80 },
  "AREA-CONN": { required: 4, lineMin: 75 },
  "AREA-INTAKE": { required: 5, lineMin: 75 },
  "AREA-SPEC": { required: 3, lineMin: 70 },
  "AREA-PLAN": { required: 5, lineMin: 80 },
  "AREA-WORKTREE": { required: 5, lineMin: 75 },
  "AREA-SANDBOX": { required: 4, lineMin: 80 },
  "AREA-RUNTIME": { required: 5, lineMin: 85 },
  "AREA-PERM": { required: 6, lineMin: 90 },
  "AREA-EXEC": { required: 5, lineMin: 75 },
  "AREA-VERIFY": { required: 4, lineMin: 75 },
  "AREA-BROWN": { required: 4, lineMin: 75 },
  "AREA-STEER": { required: 3, lineMin: 70 },
  "AREA-SHIP": { required: 2, lineMin: 70 },
  "AREA-DB": { required: 3, lineMin: 80 },
  "AREA-IPC": { required: 3, lineMin: 85 },
  "AREA-CONTRACTS": { required: 1, lineMin: 90 }, // "one table-driven test per schema family": count families when known
  "AREA-SWARM": { required: 5, lineMin: 75 },
  "AREA-PLUGIN": { required: 8, lineMin: 75 },
  "AREA-DESKTOP": { required: 3, lineMin: 80 },
  "AREA-FORK": { required: 3, lineMin: null }, // lineMin "—" in the plan
  "AREA-APP": { required: 1, lineMin: null }, // the one smoke journey (system tier)
  "AREA-RELEASE": { required: 0, lineMin: null }, // release tier, not counted in pnpm test
  // added to plan section 5 by the coordinator; required = the semicolon items in each row
  "AREA-UI": { required: 7, lineMin: 70 },
  "AREA-DAEMON-FEAT": { required: 5, lineMin: 70 },
  "AREA-TESTENV": { required: 3, lineMin: 70 },
  "AREA-METALAB": { required: 2, lineMin: 70 },
  "AREA-DICTATION": { required: 2, lineMin: 60 },
  "AREA-MCP": { required: 2, lineMin: 70 },
  "AREA-TOOLING": { required: 4, lineMin: null }, // benchmarks and corpus are release; the rest is fast
};

const TAG_RE = /^\s*\/\/\s*covers:\s*(AREA-[A-Z0-9-]+)\s*(?:[—–-]+\s*)?(.*)$/;

// Tags in the first lines of one file. Returns [{ area, description }].
export function tagsIn(text) {
  const out = [];
  for (const line of text.split(/\r?\n/).slice(0, 40)) {
    const m = TAG_RE.exec(line);
    if (m) out.push({ area: m[1], description: m[2].replace(/\s+/g, " ").trim().toLowerCase() });
  }
  return out;
}

export function buildCoverage(files, root = ROOT) {
  const areas = new Map();
  const ensure = (a) => {
    if (!areas.has(a)) areas.set(a, { behaviours: new Set(), files: new Set(), tests: 0 });
    return areas.get(a);
  };
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const tags = tagsIn(text);
    if (tags.length === 0) continue;
    const tests = extractTests(text).length;
    for (const t of tags) {
      const a = ensure(t.area);
      a.behaviours.add(t.description || file);
      if (!a.files.has(file)) {
        a.files.add(file);
        a.tests += tests;
      }
    }
  }
  return areas;
}

export function evaluate(areas) {
  const rows = [];
  for (const [area, req] of Object.entries(REQUIREMENTS)) {
    const got = areas.get(area);
    const behaviours = got ? got.behaviours.size : 0;
    const status =
      req.required === 0 ? "n/a" : behaviours >= req.required ? "OK" : `SHORT by ${req.required - behaviours}`;
    rows.push({
      area,
      required: req.required,
      behaviours,
      files: got ? got.files.size : 0,
      tests: got ? got.tests : 0,
      lineMin: req.lineMin == null ? "-" : `${req.lineMin}%`,
      status,
    });
  }
  const extra = [...areas.keys()].filter((a) => !REQUIREMENTS[a]);
  return { rows, extra, short: rows.filter((r) => r.status.startsWith("SHORT")) };
}

function main() {
  const files = listRepoFiles(ROOT).filter(isTestFile);
  const { rows, extra, short } = evaluate(buildCoverage(files));
  const head = ["area", "required", "behaviours", "files", "tests", "line min", "status"];
  const body = rows.map((r) => [r.area, r.required, r.behaviours, r.files, r.tests, r.lineMin, r.status]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => String(b[i]).length)));
  const fmt = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join("  ");
  console.log(fmt(head));
  console.log(fmt(widths.map((w) => "-".repeat(w))));
  for (const b of body) console.log(fmt(b));
  if (extra.length) console.log(`\nnot in plan section 5 (ignored): ${extra.join(", ")}`);
  const total = rows.reduce((s, r) => s + Math.min(r.behaviours, r.required), 0);
  const need = rows.reduce((s, r) => s + r.required, 0);
  console.log(`\nbehaviours covered (capped per area): ${total} of ${need}; short areas: ${short.length}`);
  return short.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}

// covers: AREA-TOOLING — masking, test-title extraction, glob and CSV helpers used by the migration scripts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractTests,
  globToRegExp,
  importSpecs,
  lineDiff,
  maskSource,
  matchClose,
  parseCsv,
  sleepCalls,
  splitTopLevel,
  toCsv,
  tierOf,
  isTestFile,
} from "./lib.mjs";

test("maskSource keeps the length and blanks comments and string contents", () => {
  const src = 'const a = "x // y"; // gone\n/* gone */ b = `t`;';
  const blank = maskSource(src, { strings: "blank" });
  assert.equal(blank.length, src.length);
  assert.ok(!blank.includes("gone"));
  assert.ok(!blank.includes("x // y"));
  assert.ok(blank.includes("const a ="));
  const keep = maskSource(src, { strings: "keep" });
  assert.ok(keep.includes('"x // y"'));
  assert.ok(!keep.includes("gone"));
});

test("maskSource reads a backtick or quote inside a regex literal as regex text, not as a string start", () => {
  // a lone backtick in a regex: the old masker opened a template string here and hid every later line
  const src = ["const ticks = /[`]/g;", 'const special = /["\'`]|\\/\\/|\\/\\*/g;', 'it("still found", () => {});'].join("\n");
  assert.deepEqual(extractTests(src).map((t) => t.title), ["still found"]);
  const keep = maskSource(src, { strings: "keep" });
  assert.equal(keep, src);
  const blank = maskSource(src, { strings: "blank" });
  assert.equal(blank.length, src.length);
  assert.ok(!blank.includes("\\/\\/"));
  assert.ok(blank.includes("const ticks ="));
});

test("maskSource handles regex after return, a slash inside a class, and leaves division alone", () => {
  const ret = 'function f(x) { return /[`]/.test(x); }\nit("after return", () => {});';
  assert.deepEqual(extractTests(ret).map((t) => t.title), ["after return"]);
  const cls = 'const r = /[/]x/;\nit("after class", () => {});';
  assert.deepEqual(extractTests(cls).map((t) => t.title), ["after class"]);
  const division = "const r = a / b + c / d;";
  assert.equal(maskSource(division, { strings: "blank" }), division);
  const afterString = 'const s = "q" / 2; const t = `x`;';
  assert.equal(maskSource(afterString, { strings: "blank" }).length, afterString.length);
});

test("extractTests reads it, test, each and trailing timeouts", () => {
  const src = [
    'it("first one", () => {});',
    'test.skip("second", () => {});',
    'it.each([[1], [2]])("row %s", (n) => {});',
    "it(name, () => {});",
    'it("slow", () => {}, 120_000);',
  ].join("\n");
  const tests = extractTests(src);
  assert.deepEqual(
    tests.map((t) => t.title),
    ["first one", "second", "row %s", "<dynamic: name>", "slow"],
  );
  assert.equal(tests[4].timeout, 120000);
  assert.equal(tests[0].line, 1);
});

test("extractTests ignores it() inside comments and strings", () => {
  const src = '// it("commented out", () => {})\nconst s = "it(\\"in a string\\")";\nit("real", () => {});';
  assert.deepEqual(extractTests(src).map((t) => t.title), ["real"]);
});

test("matchClose and splitTopLevel respect nesting", () => {
  const s = "f(a, g(b, c), { x: 1, y: [2, 3] }) tail";
  const open = s.indexOf("(");
  const close = matchClose(s, open);
  assert.equal(s[close], ")");
  const parts = splitTopLevel(s, open + 1, close).map((p) => s.slice(p.start, p.end).trim());
  assert.deepEqual(parts, ["a", "g(b, c)", "{ x: 1, y: [2, 3] }"]);
});

test("sleepCalls reads setTimeout and sleep delays", () => {
  const masked = maskSource('await sleep(120); await new Promise((r) => setTimeout(r, 50)); setTimeout(fn, delay);', {
    strings: "blank",
  });
  const calls = sleepCalls(masked);
  assert.deepEqual(
    calls.map((c) => [c.kind, c.ms]),
    [
      ["setTimeout", 50],
      ["setTimeout", null],
      ["sleep", 120],
    ],
  );
});

test("globToRegExp handles **, * and plain prefixes", () => {
  assert.ok(globToRegExp("apps/**/x.test.ts").test("apps/daemon/tests/x.test.ts"));
  assert.ok(globToRegExp("apps/**/x.test.ts").test("apps/x.test.ts"));
  assert.ok(!globToRegExp("apps/*/x.test.ts").test("apps/a/b/x.test.ts"));
  assert.ok(globToRegExp("packages/ipc").test("packages/ipc/tests/a.test.ts"));
  assert.ok(!globToRegExp("packages/ip").test("packages/ipc/tests/a.test.ts"));
});

test("CSV round-trips quotes, commas and newlines", () => {
  const cols = ["a", "b"];
  const rows = [{ a: 'x,"y"', b: "line1\nline2" }, { a: "plain", b: "" }];
  const back = parseCsv(toCsv(cols, rows));
  assert.deepEqual(back, rows);
});

test("importSpecs lists module specifiers from import, export and require", () => {
  const code = 'import a from "x";\nexport * from "./y.js";\nconst b = require("z");\nawait import("@ef-harness/w");';
  assert.deepEqual(importSpecs(code).sort(), ["./y.js", "@ef-harness/w", "x", "z"]);
});

test("lineDiff marks removed and added lines", () => {
  const d = lineDiff("a\nb\nc", "a\nB\nc");
  assert.deepEqual(
    d.filter((l) => l.type !== " ").map((l) => `${l.type}${l.text}`),
    ["-b", "+B"],
  );
});

test("tierOf and isTestFile follow the file name", () => {
  assert.equal(tierOf("x/a.test.ts"), "fast");
  assert.equal(tierOf("x/a.system.test.ts"), "system");
  assert.equal(tierOf("x/a.release.test.mjs"), "release");
  assert.equal(isTestFile("x/a.test.ts.txt"), false);
  assert.equal(isTestFile("x/a.spec.tsx"), true);
});

// covers: AREA-TOOLING — label rules for *.live.test.* files and the fixed ensure-harnessd label
import { needsRealKeyOrInternet, proposeLabel } from "./inventory.mjs";

const base = { spawn: true, daemon: true, git: false, powershell: false, chromium: false, sleepCalls: 0, titles: "", mergeFolder: false, oldWindow: false };

test("a live test needing a real key or internet is MOVE-RELEASE, otherwise REWRITE-SYSTEM", () => {
  const f = { ...base, path: "apps/opencode-plugin/test/x.live.test.ts" };
  assert.equal(proposeLabel({ ...f, externalDeps: true }), "MOVE-RELEASE");
  assert.equal(proposeLabel({ ...f, externalDeps: false }), "REWRITE-SYSTEM");
  assert.equal(needsRealKeyOrInternet('const k = process.env.OPENAI_API_KEY;'), true);
  assert.equal(needsRealKeyOrInternet('await fetch("http://127.0.0.1:4000/x");'), false);
  assert.equal(needsRealKeyOrInternet('await fetch("https://api.openai.com/v1/x");'), true);
});

test("ensure-harnessd is REWRITE-FAST and benchmarks are MOVE-RELEASE", () => {
  assert.equal(proposeLabel({ ...base, path: "apps/desktop/tests/bootstrap/ensure-harnessd.test.ts", oldWindow: true, externalDeps: false }), "REWRITE-FAST");
  assert.equal(proposeLabel({ ...base, path: "benchmarks/tests/smoke.test.ts", externalDeps: false }), "MOVE-RELEASE");
  assert.equal(proposeLabel({ ...base, path: "spikes/tests/x.test.ts", externalDeps: false }), "DELETE");
});

test("extractTests keeps a backtick inside a substitution from ending the outer template", () => {
  const src = 'it(`a ${opts.scope ?? "`x`"} b`, () => {});\nit("second", () => {});\n';
  assert.deepEqual(
    extractTests(src).map((t) => t.title),
    ['a ${opts.scope ?? "`x`"} b', "second"],
  );
});

test("extractTests reads a nested template inside a substitution", () => {
  const src = "it(`outer ${`inner ${n}`} tail`, () => {});\nit(\"after\", () => {});\n";
  assert.deepEqual(
    extractTests(src).map((t) => t.title),
    ["outer ${`inner ${n}`} tail", "after"],
  );
});

test("extractTests skips braces, comments and quotes inside a substitution", () => {
  const src = [
    "it(`pick ${ {a: 1}.a } and ${ /* a } and ` */ 2 } done`, () => {});",
    "it(`quote ${'}'} here`, () => {});",
    'it("plain", () => {});',
  ].join("\n");
  assert.deepEqual(
    extractTests(src).map((t) => t.title),
    ["pick ${ {a: 1}.a } and ${ /* a } and ` */ 2 } done", "quote ${'}'} here", "plain"],
  );
});

test("extractTests keeps the line of a test that follows a nested template", () => {
  const src = 'describe(`d ${x ?? "`q`"}`, () => {\n  it("inner", () => {});\n});\n';
  const tests = extractTests(src);
  assert.deepEqual(tests.map((t) => t.title), ["inner"]);
  assert.equal(tests[0].line, 2);
});

test("maskSource keeps the length and newlines of a template with a nested backtick", () => {
  const src = 'it(`a ${x ?? "`y`"} b`, () => {});\nit("z", () => {});';
  const masked = maskSource(src, { strings: "blank" });
  assert.equal(masked.length, src.length);
  assert.equal(masked.split("\n").length, src.split("\n").length);
  assert.ok(masked.includes('it("z"'.slice(0, 2)));
});

test("a template whose substitution never closes swallows the rest of the file", () => {
  const src = "it(`open ${ never closed\nit(\"lost\", () => {});";
  const tests = extractTests(src);
  assert.equal(tests.length, 1);
  assert.ok(tests[0].title.includes("never closed") && tests[0].title.includes('"lost"'));
  assert.equal(maskSource(src, { strings: "blank" }).length, src.length);
});

test("extractTests reads the title of it.skipIf and it.runIf two-step calls", () => {
  const src = [
    'it.skipIf(chrome.length === 0)("lets a typed message leave the box", async () => {});',
    'it.runIf(process.platform === "win32")("uses the named pipe", () => {});',
    'it("plain", () => {});',
  ].join("\n");
  assert.deepEqual(
    extractTests(src).map((t) => t.title),
    ["lets a typed message leave the box", "uses the named pipe", "plain"],
  );
});

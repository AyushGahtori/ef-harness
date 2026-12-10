// covers: AREA-TOOLING — ledger row parsing and the status rules used by ledger.mjs check
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { baselineRowsFrom, checkLedgers, ledgerFileText, parseLedger, validateRow } from "./ledger.mjs";

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh-ledger-test-"));
  fs.mkdirSync(path.join(root, "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "pkg", "new.test.ts"), 'import { it } from "vitest";\nit("refuses a second instance", () => {});\n');
  return root;
}

test("parseLedger reads rows, skips the header and keeps escaped pipes", () => {
  const text = [
    "# Ledger",
    "| old file | old test | new file::test | status |",
    "|---|---|---|---|",
    "| a.test.ts | a \\| b |  |  |",
    "| a.test.ts | done | pkg/new.test.ts::refuses a second instance | MIGRATED |",
  ].join("\n");
  const rows = parseLedger(text);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].test, "a | b");
  assert.equal(rows[0].status, "");
  assert.equal(rows[1].status, "MIGRATED");
});

test("validateRow rejects empty, unknown and reason-less statuses", () => {
  const root = fixtureRoot();
  assert.equal(validateRow({ target: "", status: "" }, root), "empty status");
  assert.match(validateRow({ target: "", status: "DONE" }, root), /unknown status/);
  assert.match(validateRow({ target: "", status: "DROPPED" }, root), /needs a reason/);
  assert.equal(validateRow({ target: "", status: "DROPPED: only checked log text" }, root), null);
  assert.match(validateRow({ target: "", status: "REPLACED-BY-SMOKE" }, root), /unknown status/);
  assert.equal(validateRow({ target: "", status: "REPLACED-BY-SMOKE (step 3)" }, root), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test("validateRow checks that MIGRATED points at a real test name", () => {
  const root = fixtureRoot();
  const ok = validateRow({ target: "pkg/new.test.ts::refuses a second instance", status: "MIGRATED" }, root);
  assert.equal(ok, null);
  assert.match(validateRow({ target: "pkg/new.test.ts::no such test", status: "MERGED" }, root), /no test named/);
  assert.match(validateRow({ target: "pkg/missing.test.ts::x", status: "MIGRATED" }, root), /does not exist/);
  assert.match(validateRow({ target: "", status: "MIGRATED" }, root), /needs "new file::test"/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("ledgerFileText writes one row per title with an empty status cell", () => {
  const root = fixtureRoot();
  const row = {
    path: "pkg/old.test.ts",
    area_id: "AREA-BOOT",
    tests_count: "2",
    it_titles: "first | piped; second",
  };
  const text = ledgerFileText("AREA-BOOT", [row], root);
  const rows = parseLedger(text);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === ""));
  assert.equal(rows[0].test, "first | piped");
  fs.rmSync(root, { recursive: true, force: true });
});

// ---- baseline-driven check ----------------------------------------------------------------------------------------


function checkFixture(ledgerLines, baseline, extraFiles = {}) {
  const root = fixtureRoot();
  for (const [rel, text] of Object.entries(extraFiles)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const dir = path.join(root, "ledger");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "AREA-T.md"), ["| old file | old test | new file::test | status |", "|---|---|---|---|", ...ledgerLines].join("\n") + "\n");
  const result = checkLedgers({ baseline, dir, root, areas: ["AREA-T"] });
  fs.rmSync(root, { recursive: true, force: true });
  return result;
}

const base = (title, file = "pkg/old.test.ts") => ({ path: file, area_id: "AREA-T", title });

test("every baseline row needs a status: a blank one is an error and counted as empty", () => {
  const result = checkFixture(["| pkg/old.test.ts | first |  |  |"], [base("first")]);
  assert.equal(result.areas[0].empty, 1);
  assert.ok(result.errors.some((e) => /empty status/.test(e)));
});

test("a baseline row with no ledger row at all is an error and counted as missing", () => {
  const result = checkFixture([], [base("first")]);
  assert.equal(result.areas[0].missing, 1);
  assert.ok(result.errors.some((e) => /no ledger row for this old test/.test(e)));
});

test("MIGRATED and MOVED-RELEASE targets are checked against the current tree, title included", () => {
  const lines = [
    "| pkg/old.test.ts | a | pkg/new.test.ts::refuses a second instance | MIGRATED |",
    "| pkg/old.test.ts | b | pkg/new.test.ts::no such test | MIGRATED |",
    "| pkg/old.test.ts | c | pkg/new.test.ts::no such test | MOVED-RELEASE |",
    "| pkg/old.test.ts | d | pkg/new.test.ts::refuses a second instance | MOVED-RELEASE |",
  ];
  const result = checkFixture(lines, [base("a"), base("b"), base("c"), base("d")]);
  assert.equal(result.areas[0].invalid, 2);
  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.some((e) => /MIGRATED: no test named/.test(e)));
  assert.ok(result.errors.some((e) => /MOVED-RELEASE: no test named/.test(e)));
});

test("new files and new titles need no rows", () => {
  const result = checkFixture(
    ["| pkg/old.test.ts | x | pkg/new.test.ts::refuses a second instance | MIGRATED |"],
    [base("x")],
    { "pkg/brand-new.test.ts": 'import { it } from "vitest";\nit("a title nobody ledgered", () => {});\n' },
  );
  assert.deepEqual(result.errors, []);
});

test("a current file with fewer titles than its old rows is not an error", () => {
  // The old file had three titles; the current file has one. Each old row still needs a status, and it validates.
  const lines = [
    "| pkg/new.test.ts | one | pkg/new.test.ts::refuses a second instance | MIGRATED |",
    "| pkg/new.test.ts | two | | REPLACED-BY-SMOKE (step 2) |",
    "| pkg/new.test.ts | three | | DROPPED: superseded by the smoke suite |",
  ];
  const result = checkFixture(lines, [base("one", "pkg/new.test.ts"), base("two", "pkg/new.test.ts"), base("three", "pkg/new.test.ts")]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.areas[0].rows, 3);
});

test("a blank ledger row for a title that is not in the baseline is still an error", () => {
  const result = checkFixture(["| pkg/old.test.ts | stray |  |  |"], []);
  assert.equal(result.areas[0].empty, 1);
  assert.ok(result.errors.some((e) => /empty status \(not in the baseline\)/.test(e)));
});

test("baselineRowsFrom keeps the old path and area, one row per old title", () => {
  const rows = baselineRowsFrom([{ path: "pkg/old.test.ts", area_id: "AREA-T", tests_count: "2", it_titles: "first; second" }]);
  assert.deepEqual(rows, [
    { path: "pkg/old.test.ts", area_id: "AREA-T", title: "first" },
    { path: "pkg/old.test.ts", area_id: "AREA-T", title: "second" },
  ]);
});

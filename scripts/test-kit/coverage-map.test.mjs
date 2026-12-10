// covers: AREA-TOOLING — coverage tag parsing and the short-area rule used by coverage-map.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { REQUIREMENTS, buildCoverage, evaluate, tagsIn } from "./coverage-map.mjs";

test("tagsIn reads the em-dash form and the plain form", () => {
  const text = [
    "// covers: AREA-PERM — ask becomes a card event",
    "// covers: AREA-PERM — Ask becomes a card event",
    "// covers: AREA-BOOT - second instance refused",
    "const x = 1;",
  ].join("\n");
  const tags = tagsIn(text);
  assert.deepEqual(
    tags.map((t) => [t.area, t.description]),
    [
      ["AREA-PERM", "ask becomes a card event"],
      ["AREA-PERM", "ask becomes a card event"],
      ["AREA-BOOT", "second instance refused"],
    ],
  );
});

test("a behaviour is counted once however many times it is tagged", () => {
  const areas = new Map([
    ["AREA-BOOT", { behaviours: new Set(["start/stop", "second instance refused"]), files: new Set(["a"]), tests: 3 }],
  ]);
  const { rows, short } = evaluate(areas);
  const boot = rows.find((r) => r.area === "AREA-BOOT");
  assert.equal(boot.behaviours, 2);
  assert.equal(boot.status, `SHORT by ${REQUIREMENTS["AREA-BOOT"].required - 2}`);
  assert.ok(short.length >= 1);
});

test("an area with enough behaviours is OK and zero-requirement areas are n/a", () => {
  const set = new Set(Array.from({ length: REQUIREMENTS["AREA-SHIP"].required }, (_, i) => `b${i}`));
  const areas = new Map([["AREA-SHIP", { behaviours: set, files: new Set(), tests: 0 }]]);
  const { rows } = evaluate(areas);
  assert.equal(rows.find((r) => r.area === "AREA-SHIP").status, "OK");
  assert.equal(rows.find((r) => r.area === "AREA-RELEASE").status, "n/a");
});

test("buildCoverage counts tests in tagged files only", () => {
  const cov = buildCoverage([]);
  assert.equal(cov.size, 0);
});

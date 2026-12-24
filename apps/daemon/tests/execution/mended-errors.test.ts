// covers: one server fault that shows on every page is repaired once per round
import { expect, it } from "vitest";
import { databaseScope, fileToExtend, inScope, MendedErrors } from "../../src/execution/audit-repair.js";

const JOURNEY = 'Using "Tasks" failed at step 2 of 14 (expect status 201): the answer was 500';
const PHONE = "/ @ 375px HTTP 500 http://127.0.0.1:3000/api/tasks";
const BUTTON = "/ role=checkbox[name=Buy milk]: HTTP 500 on http://127.0.0.1:3000/api/tasks?status=open; checkbox is not on /";

it("skips every page after the fault behind the API was repaired", () => {
  const mended = new MendedErrors();
  expect(mended.covers(PHONE)).toBe(false);
  mended.add(JOURNEY);
  expect([PHONE, BUTTON].map((detail) => mended.covers(detail))).toEqual([true, true]);
  expect(mended.covers("PORT is read in src/a.ts but missing from .env.example")).toBe(false);
});

it("knows an address again, and leaves another one to its own repair", () => {
  const mended = new MendedErrors();
  mended.add(PHONE);
  expect(mended.covers(BUTTON)).toBe(true);
  expect(mended.covers("/ @ 375px HTTP 500 http://127.0.0.1:3000/api/orders")).toBe(false);
});

it("lets the repair of a missing setting edit the settings example", () => {
  expect(fileToExtend("PORT is read in src/a.ts:3 but missing from .env.example")).toEqual([".env.example"]);
  expect(fileToExtend(PHONE)).toEqual([]);
});

it("opens the tables to a repair of the whole app, when the app has any", () => {
  expect(inScope("db/migrations/0002_up.sql", databaseScope(["package.json", "db/schema.sql"]))).toBe(true);
  expect(databaseScope(["package.json", "src/db/open.ts"])).toEqual([]);
});

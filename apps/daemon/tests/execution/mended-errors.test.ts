// covers: one server fault that shows on every page is repaired once per round
import { expect, it } from "vitest";
import { databaseScope, fileToExtend, inScope, MendedErrors } from "../../src/execution/audit-repair.js";
import { crashText } from "../../src/execution/playwright-browser-port.js";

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

it("a crash repaired once is not repaired again for every page and width; another crash is", () => {
  const crash = "Uncaught TypeError: Cannot read properties of undefined (reading 'length')";
  const mended = new MendedErrors();
  expect(mended.covers(`/ @ 375px console error\n${crash}`)).toBe(false);
  mended.add(`Using "Task list" failed at step 1 of 30 (open /done): the page rendered blank. ${crash}\nIt happened in src/features/tasks/ui/TasksPage.tsx`);
  expect(mended.covers(`/ @ 375px console error\n${crash}`)).toBe(true);
  expect(mended.covers(`/done @ 1440px console error\n${crash}\nIt happened in src/features/tasks/ui/DoneListPage.tsx`)).toBe(true);
  expect(mended.covers("/ @ 375px console error\nThe above error occurred in the <TasksPage> component:\n\n    at TasksPage")).toBe(true);
  expect(mended.covers("/ @ 375px console error\nUncaught ReferenceError: total is not defined")).toBe(false);
  expect(mended.covers("/ @ 375px sideways scrolling")).toBe(false);
});

it("a crash names the app's own file it happened in, and nothing when the browser does not say", () => {
  const error = new TypeError("boom");
  error.stack = "TypeError: boom\n    at mountState (http://127.0.0.1:3000/node_modules/.vite/deps/react-dom.js:1:1)\n    at TasksPage (http://127.0.0.1:3000/src/features/tasks/ui/TasksPage.tsx?t=1:118:20)";
  expect(crashText(error)).toBe("Uncaught TypeError: boom\nIt happened in src/features/tasks/ui/TasksPage.tsx");
  error.stack = "TypeError: boom";
  expect(crashText(error)).toBe("Uncaught TypeError: boom");
});

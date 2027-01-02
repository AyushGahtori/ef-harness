// covers: a worker is handed its own task whole and first, however many rules the whole app has
import { describe, expect, it } from "vitest";
import { limitBrief } from "../../src/execution/build-coordinator-support.js";
import { briefForWorker } from "../../src/execution/task-brief.js";

const rules = [
  "- Database (src/db/database.ts): getDatabase() is the one open database for every bill and visit.",
  "- The page /reports has a link \"Sign out\" to /sign-in.",
  "- rule:money: Money is stored as whole minor units.",
  ...Array.from({ length: 200 }, (_, index) => `- RULE-${String(index)}: Something about gardens, weather, oceans and trains that has nothing in common with it, number ${String(index)}.`),
];
const step = "1. Make the bill (src/bills/create.ts): Copy the price of every visit line into the bill and store it in the database.";
const stored = [
  "project: p", "stack: clinic (web_saas)", "universal:", ...rules,
  "## START", "goal: Make the bill of a visit.", "write: src/bills/create.ts", "read: src/**", "invariants:", "highlights:", "- contract:bill contract:bill",
  "## MIDDLE", "### steps", step, "### edge-cases", "- No such visit: 404 and nothing is written.", "### invariant-rules", "- Whole units: no decimals. [rule:money] Money is stored as whole minor units.",
  "### contracts", "Makes one bill", "### visible-checks", "expect(res.status).toBe(401)", "could:", "- kb.search",
  "## END", "## Verification & Non-Negotiable Acceptance Checklist", "1. check:bill-401 check:bill-401 expect(res.status).toBe(401)",
  "", "You may also write src/bills/extra.ts.",
].join("\n");

const check = (over: object) => ({ text: "expect(res.status).toBe(401)", fields: JSON.stringify({ visibility: "visible", kind: "api", export: "POST", input: "{}", expected: "401", ...over }) });
const checks: Record<string, object> = { "check:bill-401": check({ entry_point: "POST /api/bills" }), "check:list-401": check({ entry_point: "GET /api/bills" }), "check:held-back": check({ entry_point: "POST /api/bills", visibility: "sealed" }) };
const db = {
  writer: {
    prepare: (sql: string) => ({
      all: (params: readonly string[] = []) => {
        if (sql.includes("consumes_contract")) return [{ id: "contract:bill", text: "Makes one bill.", produces: 0, fields: JSON.stringify({ method: "POST", route: "/api/bills", entry_point: "src/bills/create.ts", request_type: "{ visitId: string }", response_type: "{ id: string }", statuses: [{ code: 401, error_code: "NOT_SIGNED_IN", when: "no sign-in" }] }) }];
        if (sql.includes("kind = 'check'")) return [checks[params[0] ?? ""]].filter(Boolean);
        if (sql.includes("dst AS id")) return [{ id: "bills-store" }];
        if (sql.includes("src AS id")) return [{ id: "bills-page" }];
        return [{ fields: JSON.stringify({ task_type: "leaf", brief_packet: { checks_visible: Object.keys(checks) } }) }];
      },
    }),
  },
};
const brief = () => briefForWorker(db as never, { taskId: "bill-create", writeScope: ["src/bills/create.ts"] }, stored);

describe("what a worker is handed", () => {
  it("keeps the task whole and first, where the old cut kept only the rules of the app", () => {
    expect(limitBrief(stored)).not.toContain(step);
    const text = brief();
    for (const part of ["goal: Make the bill of a visit.", step, "No such visit: 404", "You may also write src/bills/extra.ts."]) expect(text).toContain(part);
    expect(text.indexOf(step)).toBeLessThan(text.indexOf("# The project"));
  });

  it("says what goes in and out of the address, which tests are its own, and where it is merged", () => {
    const text = brief();
    expect(text).toContain("You make POST /api/bills: Makes one bill.\n  takes { visitId: string }\n  gives { id: string }\n  answers 401 NOT_SIGNED_IN (no sign-in)");
    expect(text).toContain("- bill-401: POST /api/bills, given {}, expects 401: expect(res.status).toBe(401)");
    expect(text).toContain("Not yours, other tasks of this feature make these pass: list-401.");
    expect(text).not.toContain("held-back");
    expect(text).toContain("Already merged, build on it: bills-store.\nMerged after yours and building on it: bills-page.");
  });

  it("keeps the project rules that touch the task and leaves the rest to a search", () => {
    const project = brief().split("# The project")[1]!;
    expect(project).toContain("getDatabase() is the one open database");
    expect(project).not.toContain("gardens");
    expect(project).not.toContain("/reports");
    expect(project).not.toContain("rule:money");
    expect(project).toMatch(/…and \d+ more rules of the whole app/);
  });

  it("leaves a brief of another shape as it is", () => {
    expect(briefForWorker(db as never, { taskId: "x", writeScope: [] }, "Call checkSession.")).toBe("Call checkSession.");
  });
});

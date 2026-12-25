// covers: AREA-PLAN — the scorecard finds each fault in a made-up plan, and nothing in a sound one
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";

import { loadPlan } from "./load.mjs";
import { scorePlan } from "./measures.mjs";
import { render } from "./score.mjs";

/** A tea shop: one public page, one owner page, sessions stored, one setup task. */
function soundPlan() {
  const task = (id, extra = {}) => ({ id, goal: `Build ${id}.`, behaviors: ["does its work"], requirementIds: ["REQ-1"], contractIds: [], files: [], ...extra });
  return {
    decisions: ["| What | Customers do not need an account. | explicit |", "| Orders | Customers cannot change an order. | explicit |"],
    schema: "CREATE TABLE teas (\n  id TEXT,\n  name TEXT\n);\nCREATE TABLE sessions (\n  id TEXT,\n  token TEXT\n);\n",
    architecture: "# Tea\n\nThe owner signs in and gets a session cookie. GET /api/teas lists the teas.\n\n| Page | For | Reached from | Leads to |\n| --- | --- | --- | --- |\n| `/` | anyone | people start here | - |\n\n## Open questions\n\n1. Which green is the header?\n",
    product: "# Plan\n\n## Version 1\n\n### See the teas\n\n## Comes later\n\n- **Gift cards**: nobody asked for them yet (proposed by EF)\n",
    features: {
      "F-Teas": {
        tasks: [
          task("teas-route", { contractIds: ["list"], goal: "Answer GET /api/teas.", checks: [{ id: "check-name", kind: "unit", exportName: "teaName", example: { input: '["green"]', expected: '"Green"', assertion: "" } }] }),
          task("teas-page", { files: ["src/teas.tsx"] }),
        ],
        journey: [{ do: "goto", path: "/" }],
        requirementGroups: [{ groupId: "REQ-1", members: [{ id: "R1", text: "A visitor sees the teas." }] }],
      },
    },
    contracts: [{ id: "list", method: "GET", route: "/api/teas", producer: "F-Teas", statuses: [{ code: 200 }, { code: 500 }], request_type: "void", response_type: "{ items: { id: string; name: string }[] }" }],
    pages: [{ kind: "route", path: "/", featureId: "F-Teas", files: ["src/teas.tsx"] }],
    docs: [
      { id: "P0.1", wave: 0, goal: "Project scaffold", writes: ["src/features/teas/index.ts"], exports: ["- Exports `teaName` (function): teaName(db: DatabaseSync, id: string): string"] },
      { id: "teas-route", wave: 1, goal: "Answer GET /api/teas.", exports: ["- Exports `teaName` (function): teaName(db: DatabaseSync, id: string): string", "- Exports `GET` (function): GET(request: Request): Promise<Response>"] },
      { id: "teas-page", wave: 1, goal: "Show the teas from GET /api/teas.", depends: ["teas-route"] },
    ],
    answers: [],
  };
}

function write(plan) {
  const root = tempDir("ef-plan-score");
  const plans = path.join(root, "plans");
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(plans, name)), { recursive: true });
    fs.writeFileSync(path.join(plans, name), text);
  };
  put("DECISIONS.md", `# Settled\n\n| Question | Answer | Basis |\n| --- | --- | --- |\n${plan.decisions.join("\n")}\n`);
  put("schema.sql", plan.schema);
  put("ARCHITECTURE.md", plan.architecture);
  if (plan.product) put("PRODUCT.md", plan.product);
  for (const [id, feature] of Object.entries(plan.features)) put(`features/${id}.json`, JSON.stringify({ featureId: id, ...feature }, null, 2));
  plan.docs.forEach((doc, i) => {
    const depends = (doc.depends ?? []).map((id) => `Task 001 (${id})`).join(", ") || "none";
    const writes = (doc.writes ?? []).map((file) => `\`${file}\``).join(", ");
    const steps = (doc.steps ?? []).map((file) => `- [ ] Do it (\`${file}\`)`).join("\n");
    put(`tasks/${String(i)}.md`, `## Task ${String(i)}\n\n- Task ID & Wave: Task ${String(i)} / wave ${String(doc.wave)} (${doc.id})\n- Depends On: ${depends}\n- Owned Write Scope: ${writes}\n\n#### Goal\n\n${doc.goal}\n\n#### Scope And Implementation Requirements\n\n${steps}\n\n#### Interfaces And Handoffs\n\n${(doc.exports ?? []).join("\n")}\n`);
  });
  const dbPath = path.join(root, "state.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE meta(key TEXT, value TEXT); CREATE TABLE nodes(id TEXT, kind TEXT, title TEXT, text TEXT, fields TEXT, status TEXT)");
  const meta = db.prepare("INSERT INTO meta VALUES (?, ?)");
  meta.run("pipeline_plan_snapshot", JSON.stringify({ wiringNeeds: plan.pages, tasks: [] }));
  meta.run("research_citations", "[]");
  if (plan.productPlan) meta.run("product_plan", JSON.stringify({ plan: plan.productPlan }));
  const node = db.prepare("INSERT INTO nodes VALUES (?, ?, ?, ?, ?, 'active')");
  for (const contract of plan.contracts) node.run(contract.id, "contract", contract.id, "", JSON.stringify(contract));
  for (const [id, kind, text] of plan.answers) node.run(id, kind, id, text, "{}");
  db.close();
  return { plans, dbPath };
}

function score(change = () => undefined) {
  const plan = soundPlan();
  change(plan);
  const { plans, dbPath } = write(plan);
  const before = fs.readFileSync(dbPath);
  const measures = Object.fromEntries(scorePlan(loadPlan(plans, dbPath)).map((m) => [m.id, m]));
  expect(fs.readFileSync(dbPath).equals(before)).toBe(true);
  expect(fs.readdirSync(path.dirname(dbPath)).sort()).toEqual(["plans", "state.db"]);
  return measures;
}

const FAULTS = [
  ["contradictions", (p) => void (p.architecture += "\nA signed-in customer gets 403.\n")],
  ["contradictions", (p) => void (p.architecture += "\nA customer may update and delete orders.\n")],
  ["machine_text_files", (p) => void (p.architecture += "\nALL ea|admin|normal|read => allow\n")],
  ["machine_text_requirements", (p) => void p.answers.push(["SI-1", "spec_item", "no_input_to_reject"])],
  ["idle_features", (p) => void (p.features["F-Export"] = { tasks: [{ id: "export-route", goal: "Answer the export.", requirementIds: ["REQ-1"] }] })],
  ["empty_tasks", (p) => void p.features["F-Teas"].tasks.push({ id: "settings", goal: "Return the settled choices.", requirementIds: ["x"] })],
  ["empty_tasks", (p) => void p.features["F-Teas"].tasks.push({ id: "no-pay", goal: "Answer whether a payment may be taken, always no.", requirementIds: ["x"], checks: [{ example: { input: "[]", expected: "false" } }] })],
  ["empty_tasks", (p) => void p.features["F-Teas"].tasks.push({ id: "session", goal: "Implement auth session contract for teas", requirementIds: ["x"], checks: [{ example: { input: "{}", expected: "ok" } }] })],
  ["open_questions", (p) => void (p.architecture = p.architecture.replace("Which green is the header?", "Where is the session token kept?"))],
  ["missing_data", (p) => void (p.schema = p.schema.replace(/CREATE TABLE sessions[\s\S]*/, ""))],
  ["missing_data", (p) => void (p.contracts[0].request_type = "{ reason?: string }")],
  ["route_conflicts", (p) => void (p.architecture += "\nThe check calls POST /api/teas.\n")],
  ["route_conflicts", (p) => void (p.architecture += "\nGET /api/teas answers 200, 401 or 500.\n")],
  ["page_coverage", (p) => void (p.features["F-Teas"].journey = [])],
  ["journey_steps", (p) => void p.features["F-Teas"].journey.push({ do: "request", method: "GET", path: "/api/teas/{id}" })],
  ["journey_steps", (p) => void p.features["F-Teas"].journey.push({ do: "request", method: "GET", path: "/api/teas/:teaId" })],
  ["missing_dependencies", (p) => {
    p.features["F-Orders"] = { tasks: [{ id: "orders-page", goal: "Order a tea.", requirementIds: ["REQ-1"], files: ["src/order.tsx"] }] };
    p.docs.push({ id: "orders-page", wave: 2, goal: "Load GET /api/teas." });
  }],
  ["unfit_checks", (p) => void (p.features["F-Teas"].tasks[0].checks[0].example.expected = "true")],
  ["handler_shapes", (p) => void p.docs.push({ id: "orders-route", wave: 1, goal: "Orders.", exports: ["- Exports `POST` (function): POST(req: { body: string }): { status: number }", "- Exports `GET` (function): GET(request: Request): Promise<Response>", "- Exports `PUT` (function): PUT(request: Request): Promise<Response>"] })],
  ["unreachable_pages", (p) => void (p.architecture += "\n| `/order` | anyone | nothing | - |\n")],
  ["existence_checks", (p) => void (p.features["F-Teas"].tasks[0].checks[0].example.assertion = "module_contract")],
  ["pages_behind_index", (p) => void p.docs.push({ id: "teas-index", wave: 1, goal: "Index.", writes: ["src/features/teas/index.ts"], exports: ["- Exports `listTeas` (function): listTeas(): Tea[]", "- Exports `TeaPage` (component): TeaPage(): JSX.Element"] })],
  ["setup_tasks", (p) => {
    p.docs[0].goal = "Auth and tenant middleware";
    p.decisions.push("| Who | single_space | explicit |");
  }],
  ["code_tasks_without_test", (p) => void p.docs.push({ id: "teas-route", wave: 1, goal: "Rules.", writes: ["src/features/teas/rules.ts"] })],
  ["steps_outside_files", (p) => void p.docs.push({ id: "teas-page", wave: 1, goal: "Page.", writes: ["src/teas.tsx", "tests/teas/teas-page.test.ts"], steps: ["src/other.ts"] })],
  ["requirements_without_task", (p) => void p.answers.push(["LEAFGROUP-009", "spec_item", "Teas have prices."])],
  ["tasks_without_requirement", (p) => void p.features["F-Teas"].tasks.push({ id: "loose", goal: "Do something." })],
];

describe("plan scorecard", () => {
  it("finds nothing wrong in a sound plan, and says what it could not check", () => {
    const m = score();
    const faulted = [...new Set(FAULTS.map(([id]) => id))].filter((id) => id !== "tasks_without_requirement");
    expect(faulted.map((id) => [id, m[id].value])).toEqual(faulted.map((id) => [id, 0]));
    expect(m.tasks_without_requirement.offenders.map((o) => o.where)).toEqual(["P0.1"]);
    expect(m.capability_coverage.value).toBeNull();
    expect(m.calls.value).toBeNull();
    expect(m.first_version.value).toBe(3);
    expect(m.research.value).toBe(0);
    expect([m.features.value, m.tasks.value, m.waves.value]).toEqual([1, 3, 2]);
    expect(render(Object.values(m))).toContain("Capabilities without a task or a journey: not checked");
  });

  it.each(FAULTS)("counts a fault under %s", (id, change) => {
    const clean = id === "tasks_without_requirement" ? 1 : 0;
    const found = score(change)[id];
    expect(found.value).toBeGreaterThan(clean);
    expect(found.offenders.length).toBeGreaterThan(0);
  });

  it("lets `{id}` stand where an earlier request answers with one", () => {
    const m = score((p) => void p.features["F-Teas"].journey.push({ do: "request", method: "GET", path: "/api/teas" }, { do: "request", method: "GET", path: "/api/teas/{id}" }));
    expect(m.journey_steps.value).toBe(0);
  });

  it("never prints 0 for what was not looked at", () => {
    const m = score((p) => {
      p.decisions = ["| Colour | Green. | explicit |"];
      p.features = {};
      p.docs = [];
      p.contracts = [];
      p.pages = [];
      p.product = "";
    });
    for (const id of ["contradictions", "idle_features", "empty_tasks", "missing_data", "page_coverage", "journey_steps", "setup_tasks"]) {
      expect([id, m[id].value]).toEqual([id, null]);
    }
    expect(m.contradictions.toRead.length).toBeGreaterThan(0);
  });

  it("judges capabilities and features by the product plan when there is one", () => {
    const capability = { id: "CAP-see", title: "See the teas", priority: "must" };
    const plan = (ids) => (p) => {
      p.productPlan = { capabilities: [capability], rules: [], patterns: [{ pattern: "Show prices", source: "general_knowledge" }] };
      for (const task of p.features["F-Teas"].tasks) task.requirementIds = ids;
    };
    const covered = score(plan(["CAP-see"]));
    expect([covered.capability_coverage.value, covered.idle_features.value, covered.requirements_without_task.value]).toEqual([0, 0, 0]);
    expect(covered.research.note).toBe("1 facts from general knowledge");
    const lost = score(plan(["REQ-1"]));
    expect([lost.capability_coverage.value, lost.idle_features.value]).toEqual([1, 1]);
  });

  // The feature planner is given one group, so its tasks cite the group and say in `delivers` what they build.
  it.each([
    ["to-do", ["CAP-add-task", "RULE-title"]],
    ["bakery", ["CAP-manage-products", "RULE-euros"]],
  ])("reads what each task delivers: %s", (_shape, [capabilityId, ruleId]) => {
    const plan = (delivers) => (p) => {
      p.productPlan = { capabilities: [{ id: capabilityId, title: "The thing", priority: "must" }], rules: [{ id: ruleId, text: "A rule" }], patterns: [] };
      for (const task of p.features["F-Teas"].tasks) Object.assign(task, { requirementIds: ["LEAFGROUP-001"], ...(delivers ? { delivers } : {}) });
    };
    const said = score(plan([capabilityId, ruleId]));
    expect([said.capability_coverage.value, said.idle_features.value, said.requirements_without_task.value]).toEqual([0, 0, 0]);
    const unsaid = score(plan(undefined));
    expect([unsaid.capability_coverage.value, unsaid.idle_features.value, unsaid.requirements_without_task.value]).toEqual([1, 1, 2]);
  });

  it("does not take an API route for a page", () => {
    const m = score((p) => void p.pages.push({ kind: "route", path: "/api/teas", featureId: "F-Teas", files: ["src/api.ts"] }));
    expect(m.page_coverage.value).toBe(0);
  });

  it("does not take an error message about an e-mail field for sending mail", () => {
    const decided = "| Messages | The app sends no messages. | explicit |";
    const asked = score((p) => {
      p.decisions.push(decided);
      p.architecture += "\nAnswer 400 with: Send the email and password as JSON.\n";
    });
    expect(asked.contradictions.value).toBe(0);
    const mailed = score((p) => {
      p.decisions.push(decided);
      p.architecture += "\nSend the email to the customer when the tea is ready.\n";
    });
    expect(mailed.contradictions.value).toBe(1);
  });
});

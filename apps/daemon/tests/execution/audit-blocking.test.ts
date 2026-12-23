// covers: AREA-AUDIT — createBuildAuditRunner eliminates clean-app false alarms and catches DOM dead controls & tautology tests
import { describe, expect, it } from "vitest";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { createBuildAuditRunner } from "../../src/execution/audit-blocking.js";

describe("createBuildAuditRunner false-alarm filtering and real-fault checks", () => {
  const runner = createBuildAuditRunner();

  it("does not false-alarm on domain word todo, JS-wired HTML forms, file input accept lists, or empty greenfield registry", () => {
    const html = [
      "<!doctype html><html><body>",
      '<form id="todo-form"><input id="todo-input" type="file" accept=".txt,.pdf,.png" /><button type="submit">Add</button></form>',
      '<button id="filter-all" type="button">All</button>',
      "</body></html>",
    ].join("\n");
    const appJs = [
      'import { addTodo } from "./src/todo-logic.js";',
      'const form = document.getElementById("todo-form");',
      'form.addEventListener("submit", (e) => { e.preventDefault(); addTodo([], "x"); });',
      'const allBtn = document.getElementById("filter-all");',
      'allBtn.addEventListener("click", () => { console.log("all"); });',
      'const port = process.env.PORT || 3000;',
      'console.log(port);',
    ].join("\n");
    const logicJs = "/** Adds a trimmed todo item. */\nexport function addTodo(items, raw) { return [...items, String(raw).trim()]; }\n";

    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-clean",
        writeScope: ["index.html", "app.js", "src/todo-logic.js"],
        files: [
          { path: "index.html", status: "added", beforeText: "", afterText: html },
          { path: "app.js", status: "added", beforeText: "", afterText: appJs },
          { path: "src/todo-logic.js", status: "added", beforeText: "", afterText: logicJs },
        ],
        workspaceFiles: [
          { path: "index.html", content: html },
          { path: "app.js", content: appJs },
          { path: "src/todo-logic.js", content: logicJs },
        ],
      }),
    );

    expect(report.findings).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it("still catches real TODO comments, FIXME markers, and unregistered names when a registry is provided", () => {
    const code = "export function del(items) {\n  // TODO: implement delete\n  return items;\n}\nconst p = process.env.UNLISTED_VAR;\nvoid p;\n";
    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-markers",
        writeScope: ["src/logic.js"],
        files: [{ path: "src/logic.js", status: "added", beforeText: "", afterText: code }],
        workspaceFiles: [{ path: "src/logic.js", content: code }],
        registry: { names: [{ kind: "env_var", value: "PORT" }] },
      }),
    );

    expect(report.passed).toBe(false);
    expect(report.findings.some((f) => f.ruleId === "ast.marker")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "check10.unregistered-name")).toBe(true);
  });

  it("catches empty DOM addEventListener click handlers while allowing void async calls", () => {
    const appJs = [
      'const btn = document.createElement("button");',
      'btn.addEventListener("click", () => {});',
    ].join("\n");
    const validJs = [
      'const btn = document.createElement("button");',
      'btn.addEventListener("click", () => { void submitForm(); });',
    ].join("\n");
    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-empty-listener",
        writeScope: ["app.js"],
        files: [{ path: "app.js", status: "added", beforeText: "", afterText: appJs }],
        workspaceFiles: [{ path: "app.js", content: appJs }],
      }),
    );
    const validReport = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-valid-void-call",
        writeScope: ["app.js"],
        files: [{ path: "app.js", status: "added", beforeText: "", afterText: validJs }],
        workspaceFiles: [{ path: "app.js", content: validJs }],
      }),
    );

    expect(report.passed).toBe(false);
    expect(report.findings.some((f) => f.ruleId === "ast.dead-control")).toBe(true);
    expect(validReport.passed).toBe(true);
  });

  it("catches an HTML button with an id that has no event listener wired in JS", () => {
    const html = '<!doctype html><html><body><button id="logout-btn" type="button">Sign out</button></body></html>\n';
    const appJs = 'const logoutBtn = document.getElementById("logout-btn");\nvoid logoutBtn;\n';
    const report = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-unwired-btn",
        writeScope: ["public/index.html", "public/app.js"],
        files: [
          { path: "public/index.html", status: "added", beforeText: "", afterText: html },
          { path: "public/app.js", status: "added", beforeText: "", afterText: appJs },
        ],
        workspaceFiles: [
          { path: "public/index.html", content: html },
          { path: "public/app.js", content: appJs },
        ],
      }),
    );

    expect(report.passed).toBe(false);
    expect(report.findings.some((f) => f.ruleId === "ast.dead-control" && f.message.includes("logout-btn"))).toBe(true);
  });

  it("catches tautological and existence-only test files while allowing real tests", () => {
    const tautology = 'import assert from "node:assert/strict";\nassert.equal(true, true);\n';
    const weakExistence = 'import assert from "node:assert/strict";\nimport { calc } from "../src/calc.mjs";\nassert.equal(typeof calc, "function");\n';
    const realTest = 'import assert from "node:assert/strict";\nimport { calc } from "../src/calc.mjs";\nassert.equal(calc(2, 3), 5);\n';

    const r1 = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-taut",
        writeScope: ["tests/app.test.mjs"],
        files: [{ path: "tests/app.test.mjs", status: "added", beforeText: "", afterText: tautology }],
      }),
    );
    const r2 = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-weak",
        writeScope: ["tests/app.test.mjs"],
        files: [{ path: "tests/app.test.mjs", status: "added", beforeText: "", afterText: weakExistence }],
      }),
    );
    const r3 = runner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: "T-real",
        writeScope: ["tests/app.test.mjs"],
        files: [{ path: "tests/app.test.mjs", status: "added", beforeText: "", afterText: realTest }],
      }),
    );

    expect(r1.passed).toBe(false);
    expect(r1.findings.some((f) => f.ruleId === "check.tautological-test")).toBe(true);
    expect(r2.passed).toBe(false);
    expect(r2.findings.some((f) => f.ruleId === "check.tautological-test")).toBe(true);
    expect(r3.passed).toBe(true);
  });
});

// covers: AREA-PERM — OpenCode permission rules: the last matching rule wins, an unmatched action asks
// Template 1 (fast, pure logic, table-driven). Copy this shape for any rule set: one it.each table, no timers, no I/O.
import { describe, expect, it } from "vitest";
import { evaluatePermission } from "../../runtime-adapters/src/opencode/permission-rules.js";

const rules = [
  { action: "bash", resource: "*", effect: "deny" },
  { action: "bash", resource: "git status", effect: "allow" },
  { action: "bash", resource: "git push*", effect: "ask" },
  { action: "read", effect: "allow" },
  { action: "write", resource: "**/.env", effect: "deny" },
  { action: "write", resource: "src/*.ts", effect: "allow" },
];

describe("permission rules", () => {
  it.each([
    ["bash", "git status", "allow"],
    ["bash", "git push origin main", "ask"],
    ["bash", "rm -rf ./dist", "deny"],
    ["read", "anything/at/all.md", "allow"],
    ["write", "config/prod/.env", "deny"],
    ["write", "src/add.ts", "allow"],
    ["write", "src\\add.ts", "allow"],
    ["network", "https://example.invalid", "ask"],
  ])("%s on %s -> %s", (action, resource, expected) => {
    expect(evaluatePermission(rules, action, resource)).toBe(expected);
  });

  it("asks when there is no permission object at all", () => {
    expect(evaluatePermission(undefined, "bash", "git status")).toBe("ask");
  });
});

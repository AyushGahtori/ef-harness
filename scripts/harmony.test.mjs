// covers: AREA-TOOLING — harmony layout, secret scan, owned paths, handoff template and opencode permission rules
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contentViolations,
  decidePermission,
  forbiddenSnippets,
  handoffErrors,
  isFoundationFrozen,
  markerPattern,
  matchesOwned,
  parseFrontmatter,
  secretNeedles,
} from "./harmony-lib.mjs";
import { LIBRARY_PACKAGE_IDS } from "./layers.mjs";

describe("harmony checks", () => {
  it("library layout contains 28 packages", () => {
    expect(LIBRARY_PACKAGE_IDS.length).toBe(28);
    expect(LIBRARY_PACKAGE_IDS.includes("shared-contracts")).toBe(true);
    expect(LIBRARY_PACKAGE_IDS.includes("shared-observability")).toBe(true);
  });

  it("secret needles are assembled without storing the joined marker in this file", () => {
    const source = fs.readFileSync(new URL("./harmony.test.mjs", import.meta.url), "utf8");
    for (const needle of secretNeedles()) {
      expect(source.includes(needle)).toBe(false);
    }
    for (const snippet of forbiddenSnippets()) {
      expect(source.includes(snippet)).toBe(false);
    }
    const sample = ["sk", "_live_", "test123"].join("");
    expect(contentViolations(sample, "sample").length > 0).toBe(true);
    expect(contentViolations("ordinary sentence", "sample").length).toBe(0);
  });

  it("anchored deferral markers are allowed", () => {
    const allowed = `see ${["TO", "DO"].join("")}(DEF-12)`;
    const bare = ["TO", "DO"].join("");
    expect(markerPattern().test(allowed)).toBe(false);
    expect(markerPattern().test(bare)).toBe(true);
  });

  it("owned paths and frozen foundation files", () => {
    expect(matchesOwned("spikes/node-sqlite-electron/report.json", ["spikes/node-sqlite-electron/**"])).toBe(true);
    expect(matchesOwned("packages/db/src/driver/index.ts", ["spikes/node-sqlite-electron/**"])).toBe(false);
    expect(isFoundationFrozen("schema/state.sql")).toBe(true);
    expect(isFoundationFrozen("package.json")).toBe(true);
    expect(isFoundationFrozen("packages/db/src/driver/index.ts")).toBe(false);
    expect(isFoundationFrozen(".agent-handoffs/task-002.md")).toBe(false);
  });

  it("handoff template contract parses", () => {
    const template = fs.readFileSync(path.join(checkoutDir(), ".agent-handoffs", "TEMPLATE.md"), "utf8");
    const filled = template
      .replaceAll("Task-NNN", "Task-002")
      .replaceAll("task/NNN-<slug>", "task/002-example")
      .replaceAll("0000000000000000000000000000000000000000", "a".repeat(40));
    const parsed = parseFrontmatter(filled);
    expect(handoffErrors(parsed.data, parsed.body, { nnn: "002", requireReady: true })).toEqual([]);
  });

  it("opencode permission rules deny merge and allow status", () => {
    const config = JSON.parse(fs.readFileSync(path.join(checkoutDir(), "opencode.json"), "utf8"));
    expect(decidePermission(config.permission, "bash", "git merge origin/main")).toBe("deny");
    expect(decidePermission(config.permission, "bash", "git push")).toBe("deny");
    expect(decidePermission(config.permission, "bash", "git status --short")).toBe("allow");
    expect(decidePermission(config.permission, "webfetch", "https://example.invalid")).toBe("deny");
    expect(decidePermission(config.permission, "read", "C:/Users/someone/.ssh/id_rsa")).toBe("deny");
    expect(decidePermission(config.permission, "read", ".env.example")).toBe("allow");
    expect(decidePermission(config.permission, "read", ".env.local")).toBe("deny");
  });
});

function checkoutDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

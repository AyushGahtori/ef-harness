// covers: spec 16 section 3 — plan-score prints ten PASS/FAIL lines and a score; a tiny fixture scores 2/10
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const script = path.join(repo, "scripts", "plan-score.mjs");
const fixturePlans = path.resolve(here, "../fixtures/plan-score/plans");

/** A state folder with empty nodes and edges tables: a project with no planning data yet. */
function emptyStateFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-score-"));
  const db = new DatabaseSync(path.join(dir, "state.db"));
  db.exec(
    "CREATE TABLE nodes (id TEXT, kind TEXT, version INTEGER, content_hash TEXT, title TEXT, text TEXT, fields TEXT, status TEXT, feature TEXT, basis TEXT, owner_role TEXT, created_rev INTEGER, updated_rev INTEGER);" +
      " CREATE TABLE edges (src TEXT, type TEXT, dst TEXT, valid_from_rev INTEGER, valid_to_rev INTEGER);",
  );
  db.close();
  return dir;
}

function score(plansArg: string, stateArg: string) {
  return spawnSync(process.execPath, ["--import", "tsx", script, plansArg, stateArg], {
    cwd: repo,
    encoding: "utf8",
    timeout: 240_000,
  });
}

describe("plan-score", () => {
  it("scores the tiny fixture 2/10: Clear idea and Readable pass, the rest fail with a reason", () => {
    const run = score(fixturePlans, emptyStateFolder());
    expect(run.status).toBe(0);
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(11);
    expect(lines[0]).toMatch(/^1\. Clear idea: PASS — /);
    expect(lines[9]).toMatch(/^10\. Readable: PASS — /);
    for (const line of lines.slice(1, 9)) expect(line).toMatch(/^\d+\. .+: FAIL — /);
    expect(lines[10]).toBe("Score: 2/10");
  }, 240_000);

  it("never passes a check that the inputs cannot show: the empty state fails with cannot verify", () => {
    const run = score(fixturePlans, emptyStateFolder());
    const lines = run.stdout.trim().split("\n");
    expect(lines[1]).toContain("cannot verify");
    expect(lines[4]).toContain("cannot verify");
  }, 240_000);

  it("refuses the live EFHarness-dev folder, prints ten failures and still exits 0", () => {
    const run = score("C:/Users/x/AppData/Local/EFHarness-dev/plans", "C:/Users/x/AppData/Local/EFHarness-dev/projects/p");
    expect(run.status).toBe(0);
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(11);
    expect(lines[10]).toBe("Score: 0/10");
    expect(lines[0]).toContain("refused");
  }, 60_000);
});

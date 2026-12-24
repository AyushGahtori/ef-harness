// WP16: the generated journey scripts run with node in a temp dir, with no app running. Each one must exit non-zero with
// a connection, assertion, or Playwright message. None may say "was not executed".
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  classifyJourneyEntry,
  exportModules,
  featureJourneyTestPath,
  renderFeatureJourneyScript,
  resolveBareExport,
} from "../../src/feature-plan/journey-script.js";
import type { PlannedCheck } from "../../src/feature-plan/types.js";

let root: string;
let deadBaseUrl: string;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "ef-journey-run-"));
  deadBaseUrl = `http://127.0.0.1:${await closedPort()}`;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function check(entryPoint: string, input: string, expected: string): PlannedCheck {
  return {
    id: "journey-f",
    kind: entryPoint.startsWith("/") || entryPoint.startsWith("role=") ? "ui" : "api",
    requirementIds: [],
    visibility: "visible",
    entryPoint,
    example: { input, expected, assertion: "" },
  };
}

/** Writes the generated script where the merge queue would, then runs it with node. No app is running. */
function generateAndRun(featureId: string, entryPoint: string, input: string, expected: string, baseUrl: string) {
  const scriptPath = path.join(root, ...featureJourneyTestPath(featureId).split("/"));
  mkdirSync(path.dirname(scriptPath), { recursive: true });
  writeFileSync(scriptPath, renderFeatureJourneyScript(featureId, check(entryPoint, input, expected)));
  const env: NodeJS.ProcessEnv = { ...process.env, APP_BASE_URL: baseUrl };
  return spawnSync(process.execPath, ["--experimental-strip-types", scriptPath], { cwd: root, encoding: "utf8", env });
}

describe("generated journey scripts with no app running", () => {
  it("METHOD /path: a closed app port is a connection failure, exit 1", () => {
    const run = generateAndRun("F-api", "POST /api/orders", '{"amount":1}', "201", deadBaseUrl);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("could not connect to");
    expect(run.stderr).toContain(deadBaseUrl);
    expect(run.stderr).not.toContain("was not executed");
  });

  it("/path: without Playwright in the project, exit 1 with the Playwright message", () => {
    const run = generateAndRun("F-page", "/deck", "", "ready", deadBaseUrl);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("Playwright is not installed in this project");
    expect(run.stderr).not.toContain("was not executed");
  });

  it("role=...: without Playwright in the project, exit 1 with the Playwright message", () => {
    const run = generateAndRun("F-role", "role=main[name=Feature]", "", "ready", deadBaseUrl);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("Playwright is not installed in this project");
    expect(run.stderr).not.toContain("was not executed");
  });

  it("/path: without APP_BASE_URL set, reports APP_BASE_URL missing before loading Playwright", () => {
    const run = generateAndRun("F-no-url", "/", "", "ready", "");
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("APP_BASE_URL is not set");
    expect(run.stderr).not.toContain("Playwright is not installed");
  });
});

describe("journey entry classification", () => {
  it("sorts entries into module, api, page, and unsupported", () => {
    expect(classifyJourneyEntry("src/a.ts#greet", null)).toEqual({ kind: "module", file: "src/a.ts", exportName: "greet" });
    expect(classifyJourneyEntry("POST /api/orders", null)).toEqual({ kind: "api", method: "POST", path: "/api/orders" });
    expect(classifyJourneyEntry("role=main[name=Feature]", null)).toEqual({
      kind: "page",
      path: null,
      role: "main",
      name: "Feature",
    });
    expect(classifyJourneyEntry("/deck", null)).toEqual({ kind: "page", path: "/deck", role: null, name: null });
    expect(classifyJourneyEntry("ftp://nowhere", null).kind).toBe("unsupported");
  });

  it("an unsupported entry exits 1 with its own message, not 'was not executed'", () => {
    const run = generateAndRun("F-bad", "ftp://nowhere", "", "ready", deadBaseUrl);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("entry point is not supported: ftp://nowhere");
    expect(run.stderr).not.toContain("was not executed");
  });
});

describe("a journey that calls a module export", () => {
  function runModule(featureId: string, source: string, exportName: string, input: string, expected: string) {
    writeFileSync(path.join(root, `${featureId}.mjs`), source);
    const scriptPath = path.join(root, ...featureJourneyTestPath(featureId).split("/"));
    mkdirSync(path.dirname(scriptPath), { recursive: true });
    // The planner filled in the name twice, once as the entry point.
    const resolved = resolveBareExport({ entryPoint: exportName, exportName }, exportModules([{ files: [`${featureId}.mjs`], exports: [exportName] }]));
    writeFileSync(scriptPath, renderFeatureJourneyScript(featureId, { ...check(resolved.entryPoint, input, expected), exportName: resolved.exportName }));
    return spawnSync(process.execPath, [scriptPath], { cwd: root, encoding: "utf8" });
  }
  const pending = "export const pending = (done, all) => all.filter((id) => !done.includes(id));\n";
  const guarded = "export const guarded = (id) => { if (!id) throw Object.assign(new Error('no id'), { code: 'INVALID_INPUT' }); return id; };\n";

  it("passes a JSON list as the arguments", () => {
    const run = runModule("F-args", pending, "pending", '[["a"],["a","b"]]', '["b"]');
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("fails on a wrong answer", () => {
    expect(runModule("F-wrong", pending, "pending", '[["a"],["a","b"]]', '["a"]').status).toBe(1);
  });

  it("accepts the planned refusal, and only that one", () => {
    expect(runModule("F-throws", guarded, "guarded", '[""]', "throws INVALID_INPUT").status).toBe(0);
    expect(runModule("F-other", guarded, "guarded", '[""]', "throws NOT_FOUND").status).toBe(1);
    expect(runModule("F-quiet", guarded, "guarded", '["x"]', "throws INVALID_INPUT").status).toBe(1);
  });
});

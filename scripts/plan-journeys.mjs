// Starts each planned journey script with node and no app running (scorecard check 9). A script is real when it
// exits non-zero with a connection, assertion or Playwright message, and never says "not executed" or "not supported".
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { classifyJourneyEntry, renderFeatureJourneyScript } from "../packages/planner/src/feature-plan/journey-script.ts";

/**
 * A base URL on a port that nothing listens on: a free port, bound then released. A journey that reaches the app
 * fails with a connection message. (A port could be taken again between release and use; that is rare.)
 */
export async function unreachableBaseUrl() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}
const REAL_FAILURE = /could not connect|assertion failed|playwright/i;
const NOT_RUN = /not executed|not supported/i;

/** One journey per planned check that has an entry point, with the check shaped as renderFeatureJourneyScript expects. */
export function journeysFrom(tasks) {
  return tasks.flatMap((task) =>
    (task.checks ?? [])
      .filter((check) => typeof check.entryPoint === "string" && check.entryPoint.trim().length > 0)
      .map((check) => ({
        featureId: task.featureId,
        check: {
          id: check.id,
          kind: check.kind ?? "",
          requirementIds: [],
          visibility: "visible",
          entryPoint: check.entryPoint,
          ...(check.exportName ? { exportName: check.exportName } : {}),
          example: { input: check.input ?? "", expected: check.expected ?? "", assertion: check.assertion ?? "" },
        },
      })),
  );
}

/**
 * status: "real" (failed for a connection, assertion or Playwright reason), "not_real" (ran and did not fail that way),
 * or "cannot_run" (a module journey: it imports a file from the project, which is not present here).
 */
function runOne(dir, journey, index, baseUrl) {
  const base = { featureId: journey.featureId, checkId: journey.check.id };
  if (classifyJourneyEntry(journey.check.entryPoint, journey.check.exportName ?? null).kind === "module") {
    return { ...base, status: "cannot_run", reason: "module journey: the project is not present, so it cannot run here" };
  }
  const file = path.join(dir, `journey-${index}.mjs`);
  fs.writeFileSync(file, renderFeatureJourneyScript(journey.featureId, journey.check), "utf8");
  const result = spawnSync(process.execPath, [file], {
    cwd: dir,
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, APP_BASE_URL: baseUrl },
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  const real = typeof result.status === "number" && result.status !== 0 && REAL_FAILURE.test(output) && !NOT_RUN.test(output);
  const firstLine = output.split("\n").find((line) => line.trim().length > 0) ?? "";
  return {
    ...base,
    status: real ? "real" : "not_real",
    reason: real ? "" : firstLine.length > 0 ? firstLine : `exit ${result.status ?? result.signal ?? "unknown"}`,
  };
}

/** Runs every runnable journey against baseUrl in a temp folder that is removed afterwards. One verdict per journey. */
export function runJourneys(journeys, baseUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-journeys-"));
  try {
    return journeys.map((journey, index) => runOne(dir, journey, index, baseUrl));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

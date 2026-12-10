// covers: AREA-SANDBOX — refuses a command when no isolation selector is attached, and says so in the error
import { tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { CommandLaunchError } from "../../src/harness-run/errors.js";
import { TelemetryDb } from "../../src/harness-run/telemetry.js";

const roots: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

describe("harness run without an isolation selector", () => {
  it("refuses the command with the missing-isolation message and never runs it", async () => {
    const root = tempDir("efh-isolation-missing");
    roots.push(root);
    const worktree = path.join(root, "wt");
    const attemptTemp = path.join(root, "attempt");
    fs.mkdirSync(worktree, { recursive: true });
    const telemetry = new TelemetryDb(path.join(root, "telemetry.db"));
    // No isolation selector: the engine has nothing to run the command in, so it refuses before any process starts.
    const engine = new HarnessRunEngine({
      artifacts: new LocalArtifactManager(path.join(root, "artifacts")),
      telemetry,
      artifactRoot: path.join(root, "artifacts"),
    });
    closers.push(() => {
      engine.close();
      telemetry.close();
    });
    const failure = await engine
      .executeSandboxedCommand({
        attemptId: "no-isolation",
        worktreePath: worktree,
        attemptTempDir: attemptTemp,
        command: [process.execPath, "-e", "process.exit(0)"],
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(CommandLaunchError);
    const message = (failure as Error).message;
    expect(message).toContain("No isolation selector is attached");
    expect(message).toContain("The command was not run.");
    expect(message).not.toContain("resolved no sandbox provider");
  });
});

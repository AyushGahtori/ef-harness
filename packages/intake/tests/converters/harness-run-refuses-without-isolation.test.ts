// covers: AREA-INTAKE — the harness run engine refuses a command with the real cause when no isolation selector is attached
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HarnessRunEngine } from "@ef-harness/sandbox";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it("names the missing isolation selector instead of blaming the tiers", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh-intake-refuse-"));
  roots.push(root);
  const engine = new HarnessRunEngine({
    artifactRoot: path.join(root, "artifacts"),
    telemetryDbPath: path.join(root, "telemetry.db"),
  });
  try {
    await expect(
      engine.executeSandboxedCommand({
        attemptId: "refuse-1",
        worktreePath: root,
        command: [process.execPath, "-e", "process.exit(0)"],
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow(/No isolation selector is attached/);
  } finally {
    engine.close();
  }
});

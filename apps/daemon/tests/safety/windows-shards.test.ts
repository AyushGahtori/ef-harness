// covers: AREA-CI — a test file that needs Windows and is in no shard fails here, before the Windows run
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../../../scripts/ci/run-shard.mjs", import.meta.url));

describe("the Windows proof's file lists", () => {
  it("hold every test file that behaves differently on Windows, and only files that exist", () => {
    const run = spawnSync(process.execPath, [SCRIPT, "check"], { encoding: "utf8", windowsHide: true });
    expect(`${run.stdout}${run.stderr}`).toContain("is in a shard");
    expect(run.status).toBe(0);
  });
});

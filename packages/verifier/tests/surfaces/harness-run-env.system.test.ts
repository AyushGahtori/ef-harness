// covers: AREA-VERIFIER — a checked command-line program does not see the keys in EF's own environment
import { afterEach, expect, it, vi } from "vitest";
import { LocalHarnessRunEngine } from "../../src/surfaces/ports/harness-run.js";

afterEach(() => vi.unstubAllEnvs());

it("hides keys and tokens, and keeps the rest", async () => {
  vi.stubEnv("SOME_API_KEY", "synthetic-secret");
  vi.stubEnv("EF_HARNESS_SENTINEL", "synthetic-secret");
  vi.stubEnv("PLAIN_SETTING", "kept");
  const result = await new LocalHarnessRunEngine().executeSandboxedCommand({
    command: [process.execPath, "-e", "console.log([process.env.SOME_API_KEY, process.env.EF_HARNESS_SENTINEL, process.env.PLAIN_SETTING].join('|'))"],
    cwd: process.cwd(),
  });
  expect(result.stdout.trim()).toBe("||kept");
});

// covers: EF Center plan B7 — Connections and the build engine read the same OpenCode versions
import { DEFAULT_OPENCODE_MIN_VERSION, probeOpenCodeBinary } from "../../../../packages/runtime-adapters/src/opencode/index.js";
import { OPENCODE_BUILD_MIN_VERSION } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { buildVersionNote } from "../../src/connections/cli-command-catalog.js";

describe("OpenCode version rule", () => {
  it("uses one minimum for the engine and the Connections card", () => {
    expect(DEFAULT_OPENCODE_MIN_VERSION).toBe(OPENCODE_BUILD_MIN_VERSION);
  });

  it("says a 1.x install is fine for chat but too old for builds, exactly when the engine refuses it", () => {
    const runner = (version: string) => ({ run: () => ({ status: 0, stdout: `${version}\n acp`, stderr: "" }) });
    for (const version of ["1.19.6", "2.4.4"]) {
      expect(probeOpenCodeBinary("opencode", undefined, runner(version)).trust).not.toBe("conformance_verified");
      expect(buildVersionNote("opencode", version)).toContain(`Installed ${version}. Builds need OpenCode ${OPENCODE_BUILD_MIN_VERSION} or newer`);
    }
    for (const version of ["2.4.5", "2.10.0"]) expect(buildVersionNote("opencode", version)).toBeUndefined();
    expect(buildVersionNote("opencode", "installed")).toBeUndefined();
    expect(buildVersionNote("codex", "0.1.0")).toBeUndefined();
  });
});

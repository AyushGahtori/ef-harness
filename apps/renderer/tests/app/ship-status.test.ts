// covers: AREA-UI — the Ship tab says only what the probe and git actually reported
import { describe, expect, it } from "vitest";
import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts/packets/build-pipeline-rpc.js";
import { codingToolStatus } from "../../src/dashboard/runtime-status.js";

type Probe = NonNullable<RuntimeSnapshotSection["probe"]>;

function runtime(probe: Partial<Probe> | null, extra: Partial<RuntimeSnapshotSection> = {}): RuntimeSnapshotSection {
  return {
    activeRuntime: "opencode",
    fallbackActive: false,
    fallbackNotice: null,
    binaryPath: null,
    probe:
      probe === null
        ? null
        : {
            installed: true,
            version: "2.5.0",
            supportsAcp: true,
            trust: "conformance_verified",
            status: "ready",
            compliant: true,
            gateReason: "ok",
            message: "ok",
            ...probe,
          },
    auth: null,
    activeSessions: [],
    paused: false,
    stopped: false,
    lastProbedAt: null,
    ...extra,
  };
}

describe("coding tool status", () => {
  it("is grey and never green before anything was checked", () => {
    expect(codingToolStatus(null)).toMatchObject({ tone: "grey", badge: "Not checked yet" });
    expect(codingToolStatus(runtime(null))).toMatchObject({ tone: "grey", badge: "Not checked yet" });
  });

  it("is green only when installed, ACP capable and verified", () => {
    expect(codingToolStatus(runtime({}))).toMatchObject({ tone: "emerald", badge: "Ready" });
    expect(codingToolStatus(runtime({ trust: "disabled" })).tone).toBe("rose");
    expect(codingToolStatus(runtime({ supportsAcp: false })).tone).toBe("rose");
    expect(codingToolStatus(runtime({ status: "non_compliant" })).tone).toBe("rose");
  });

  it("names an old version, a missing tool and a fallback", () => {
    const old = codingToolStatus(runtime({ status: "version_too_old", version: "1.19.6", message: "needs 2.4.5 or newer" }));
    expect(old).toMatchObject({ tone: "amber", badge: "Too old", detail: "needs 2.4.5 or newer" });
    expect(old.headline).toContain("1.19.6");
    expect(codingToolStatus(runtime({ installed: false, status: "missing" }))).toMatchObject({ tone: "grey", badge: "Not installed" });
    const fallback = codingToolStatus(runtime({ status: "missing" }, { fallbackActive: true, fallbackNotice: "OpenCode was not found" }));
    expect(fallback).toMatchObject({ tone: "amber", detail: "Because: OpenCode was not found" });
  });
});

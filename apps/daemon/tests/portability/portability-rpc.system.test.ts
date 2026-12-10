// covers: AREA-SHIP — portability rpc exports and imports a project
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleIntegratedMethod, type IntegratedDaemonContext } from "../../src/server.js";
import { tempDir } from "@ef-harness/test-kit";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function context(root: string): IntegratedDaemonContext {
  return {
    profileDir: root,
    appVersion: "0.0.0",
    statePath: path.join(root, "state.db"),
    globalPath: path.join(root, "global.db"),
    telemetry() {
      throw new Error("telemetry is unused");
    },
    pauseBuild() {},
  };
}

describe("daemon portability RPCs", () => {
  it("exports the three modules and restores the slot cap after Orange", () => {
    const root = tempDir("ef-daemon-portability");
    directories.push(root);
    const ctx = context(root);
    const modules = handleIntegratedMethod("portability.modules", {}, ctx);
    expect(modules.handled).toBe(true);
    if (!modules.handled) return;
    const body = modules.result as { modules: string[]; vault: string };
    expect(body.modules).toEqual(["exporter", "rehydration", "broker"]);
    // The DPAPI vault only exists on Windows; every other platform reports it as unavailable.
    expect(body.vault).toBe(process.platform === "win32" ? "win32" : "unavailable");
    const slots = handleIntegratedMethod("portability.orangeSlots", {}, ctx);
    expect(slots).toEqual({ handled: true, result: { orange: 1, restored: 2, store: true } });
  });

  it("keeps a global grant and a port lease after the broker database is reopened", () => {
    const root = tempDir("ef-daemon-portability-grant");
    directories.push(root);
    const granted = handleIntegratedMethod(
      "portability.grant",
      { projectId: "proj-cafe", connectionId: "openrouter-key-1", grantId: "grant-cafe" },
      context(root),
    );
    expect(granted).toEqual({
      handled: true,
      result: { ok: true, remaining: 500_000, ports: 1 },
    });
  });

  it("rehydrates an on-disk state database with a canonical content hash", () => {
    const root = tempDir("ef-daemon-portability-state");
    directories.push(root);
    const result = handleIntegratedMethod("portability.rehydrate", {}, context(root));
    expect(result.handled).toBe(true);
    if (!result.handled) return;
    const body = result.result as {
      onDisk: boolean;
      memory: boolean;
      writerEpoch: number;
      title: string;
      hashOk: boolean;
      found: boolean;
      rollup: number;
      check: string;
    };
    expect(body.onDisk).toBe(true);
    expect(body.memory).toBe(false);
    expect(body.writerEpoch).toBe(4);
    expect(body.title).toBe("Print dialog");
    expect(body.hashOk).toBe(true);
    expect(body.found).toBe(true);
    expect(body.rollup).toBe(1);
    expect(body.check).toBe("check");
  });
});
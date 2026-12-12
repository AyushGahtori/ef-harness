// covers: AREA-METALAB — a fault-sim seed never lists the host's processes (no tasklist/ps per cold open)
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { FullDaemonFaultSimulator } from "../../src/fault-sim/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

it("runs a chaos seed without listing the host's processes", () => {
  const spawn = vi.spyOn(childProcess, "spawnSync");
  syncBuiltinESMExports();
  new FullDaemonFaultSimulator().runSingle({ seed: 7 });
  const listers = spawn.mock.calls.map((call) => call[0]).filter((command) => command === "tasklist" || command === "ps");
  expect(listers).toEqual([]);
});

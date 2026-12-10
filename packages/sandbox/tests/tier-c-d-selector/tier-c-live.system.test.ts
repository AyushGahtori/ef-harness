// covers: AREA-SANDBOX — one real Tier C launch runs a command and returns its exit code
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { killProcessTree } from "../../src/tier-c-d-selector/command-runner.js";
import { createSyntheticCapabilitySid } from "../../src/tier-c-d-selector/capability-sid.js";
import { TierCBroker } from "../../src/tier-c-d-selector/tier-c-broker.js";
import { TierCRestrictedTokenProvider } from "../../src/tier-c-d-selector/tier-c-provider.js";

/** Refusal `probe()` returns when this host cannot run a restricted-token launch. */
const TIER_C_REFUSAL = "unsupported_platform";

let broker: TierCBroker | undefined;
let root: string | undefined;

/** Stops broker lanes this test started. A live child is what makes a later temp delete fail with EPERM. */
async function stopBroker(current: TierCBroker): Promise<void> {
  const children = current.laneProcesses().filter((child) => child.exitCode === null && child.signalCode === null);
  await Promise.all(children.map((child) => killProcessTree(child)));
}

async function cleanup(): Promise<void> {
  const current = broker;
  broker = undefined;
  if (current) await stopBroker(current);
  const dir = root;
  root = undefined;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

afterAll(async () => {
  await cleanup();
});

it("launches one real Tier C command and returns its exit code", async () => {
  const probe = await new TierCRestrictedTokenProvider().probe();
  if (!probe.available) {
    expect(probe.tier).toBe("C");
    expect(probe.reason).toBe(TIER_C_REFUSAL);
    return;
  }

  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-tier-c-live-"));
  broker = new TierCBroker();
  try {
    const launched = await broker.launch({
      capabilitySid: createSyntheticCapabilitySid(),
      suspend: false,
      pidFile: path.join(root, "cmd.pid"),
      controlFile: path.join(root, "cmd.control"),
      executable: process.execPath,
      commandLine: `"${process.execPath}" -e "process.exit(0)"`,
      cwd: root,
      envText: `SystemRoot=${process.env.SystemRoot ?? "C:\\Windows"}\0\0`,
      timeoutMs: 15_000,
    });
    expect(launched.ok, launched.error ?? "Tier C launch failed").toBe(true);
    expect(launched.exitCode).toBe(0);
  } finally {
    await cleanup();
  }
});

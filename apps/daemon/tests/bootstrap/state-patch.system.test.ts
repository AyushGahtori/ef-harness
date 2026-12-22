// covers: EF Center plan A1 — one live update path for the screen
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inProcessDaemon } from "@ef-harness/test-kit";
import { preloadDaemonBundle } from "../../../../packages/test-kit/src/daemon.js";

preloadDaemonBundle();
import { createModelGateway, type ModelGateway } from "../../src/models/model-gateway.js";

interface Patch {
  readonly projectId: string;
  readonly section: string;
  readonly rev: number;
  readonly value: unknown;
}

/** A model that answers nothing useful: enough for a chat turn to change project state, with no network. */
function silentGateway(): ModelGateway {
  const complete = async (): Promise<{ text: string }> => ({ text: "{}" });
  return createModelGateway({
    providerOverride: { provider: "openai", apiKey: ["sk-", "test", "-state-patch"].join("") },
    overrideAdapters: { discoveryPrimary: { complete }, discoveryStrongerReviewer: { complete } },
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("live state patches over the real pipe", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  });

  it("sends changed sections that match a fresh snapshot, and then goes quiet", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-patch-"));
    const daemon = await inProcessDaemon({ profileDir: profile, modelGateway: silentGateway(), simTask: false, probeOnStartup: false });
    cleanups.push(async () => {
      await daemon.close();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    await daemon.hello();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-patch-ws-"));
    await daemon.call("project.create", { workspaceDir: workspace, title: "Patches" });

    const seen: Patch[] = [];
    void (async () => {
      for await (const event of daemon.events({ type: "state.patch", project: "m1" })) seen.push((event as { payload: Patch }).payload);
    })().catch(() => undefined);
    await daemon.call("chat.send", { project: "m1", target: null, text: "Build a small notes page.", clauses: [] }, "oc-patch-1");

    await expect.poll(() => seen.length, { timeout: 10_000 }).toBeGreaterThan(0);
    // Past the settle look: everything that changed has been sent.
    await wait(4_000);
    const count = seen.length;

    const snapshot = (await daemon.call("snapshot.get", { project: "m1" })) as { sections: Record<string, unknown> };
    const latest = new Map(seen.map((patch) => [patch.section, patch]));
    expect([...latest.keys()]).toEqual(expect.arrayContaining(["project", "work", "inbox", "governor"]));
    for (const [section, patch] of latest) expect(snapshot.sections[section], section).toEqual(patch.value);
    expect(snapshot.sections.revs).toEqual(Object.fromEntries([...latest].map(([section, patch]) => [section, patch.rev])));

    await wait(3_000);
    expect(seen.length, "an idle project sends nothing").toBe(count);
  });
});

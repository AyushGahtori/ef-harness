// covers: AREA-INTAKE — discovery controls: accept all, autopilot and the stage picker
import path from "node:path";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { bootInProcess, type InProcess } from "../bootstrap/in-process.js";
import type { PipeClient } from "../bootstrap/pipe-client.js";

/**
 * The window's discovery controls over the real pipe (Vision section 4, MUST items 3–4) and the read-only undo inventory
 * (MUST item 9a). Every call goes through the daemon's dispatcher to the real controller, so a stage change reaches
 * `StageDepthController.switchStage` and the persisted stage the recommendations read.
 */
describe("discovery controls and undo listing over the pipe", () => {
  const daemons: InProcess[] = [];

  afterEach(async () => {
    while (daemons.length > 0) await daemons.pop()?.stop();
  });

  async function startDaemon(label: string): Promise<{ client: PipeClient; workspaceDir: string }> {
    const d = await bootInProcess({ diffNote: "discovery-controls test" });
    daemons.push(d);
    const client = await d.connect();
    // project.create runs git init when the folder has no .git: the marker keeps a fast test from starting a process.
    const workspaceDir = path.join(tempDir(`dctl-ws-${label}`), "app");
    fs.mkdirSync(path.join(workspaceDir, ".git"), { recursive: true });
    await client.request("project.create", { workspaceDir, title: "Controls App", workItemId: `WI-${label}` });
    return { client, workspaceDir };
  }

  it("reports the default stage and idle autopilot, then persists a stage change", async () => {
    const { client } = await startDaemon("stage");
    const before = (await client.request("discovery.controls", {})) as {
      stage: string;
      stageLabel: string;
      stages: string[];
      autopilot: { enabled: boolean; halted: boolean };
    };
    expect(before.stages).toEqual(["prototype", "mvp", "production"]);
    expect(before.stage).toBe("mvp");
    expect(before.stageLabel).toBe("MVP");
    expect(before.autopilot.enabled).toBe(false);

    const changed = (await client.request("discovery.setStage", { stage: "prototype" })) as {
      stage: string;
      changed: boolean;
      label: string;
    };
    expect(changed.stage).toBe("prototype");
    expect(changed.changed).toBe(true);
    expect(changed.label).toBe("Prototype");

    const after = (await client.request("discovery.controls", {})) as { stage: string };
    expect(after.stage).toBe("prototype");

    const same = (await client.request("discovery.setStage", { stage: "prototype" })) as { changed: boolean };
    expect(same.changed).toBe(false);
  });

  it("refuses a stage that is not one of the three presets, and changes nothing", async () => {
    const { client } = await startDaemon("badstage");
    await expect(client.request("discovery.setStage", { stage: "enterprise" })).rejects.toThrow(/stage must be one of prototype, mvp, production/);
    const controls = (await client.request("discovery.controls", {})) as { stage: string };
    expect(controls.stage).toBe("mvp");
  });

  it("lists nothing to undo on a fresh project, and rejects a preview with no feature id", async () => {
    const { client } = await startDaemon("undo");
    const listing = (await client.request("undo.list", {})) as { features: unknown[] };
    expect(listing.features).toEqual([]);
    await expect(client.request("undo.preview", {})).rejects.toThrow(/undo\.preview requires featureId/);
  });

  it("refuses to preview a feature the project does not have", async () => {
    const { client } = await startDaemon("undo-missing");
    await expect(client.request("undo.preview", { featureId: "feat-does-not-exist" })).rejects.toThrow();
  });

  it("re-runs the brownfield pass for the project on request (the X-Ray retry)", async () => {
    const { client } = await startDaemon("rescan");
    const started = (await client.request("brownfield.rescan", {})) as { started: boolean; projectId: string };
    expect(started.started).toBe(true);
    expect(started.projectId.length).toBeGreaterThan(0);
  });

  it("brownfield.cancel names an unknown project and cancels nothing, without an error", async () => {
    const { client } = await startDaemon("cancel-unknown");
    const result = (await client.request("brownfield.cancel", { projectId: "no-such-project" })) as {
      cancelled: boolean;
      projectId: string | null;
    };
    expect(result).toEqual({ cancelled: false, projectId: "no-such-project" });
  });

  it("brownfield.cancel with no pass running is idempotent and names the open project", async () => {
    const { client } = await startDaemon("cancel-idle");
    const first = (await client.request("brownfield.cancel", {})) as { cancelled: boolean; projectId: string | null };
    const second = (await client.request("brownfield.cancel", {})) as { cancelled: boolean; projectId: string | null };
    expect(first.cancelled).toBe(false);
    expect(second).toEqual(first);
    expect(typeof first.projectId).toBe("string");
  });

  it("brownfield.cancel right after a rescan targets the same project and reports a boolean outcome", async () => {
    const { client } = await startDaemon("cancel-after-rescan");
    const started = (await client.request("brownfield.rescan", {})) as { projectId: string };
    const cancelled = (await client.request("brownfield.cancel", { projectId: started.projectId })) as {
      cancelled: boolean;
      projectId: string;
    };
    expect(typeof cancelled.cancelled).toBe("boolean");
    expect(cancelled.projectId).toBe(started.projectId);
  });
});

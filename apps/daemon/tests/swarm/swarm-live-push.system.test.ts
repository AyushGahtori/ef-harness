// covers: AREA-SWARM — swarm live push delivers a discovery question as a swarm event
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelCompletionRequest } from "@ef-harness/discovery";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { preloadDaemonBundle } from "../../../../packages/test-kit/src/daemon.js";

preloadDaemonBundle();
import { createModelGateway, type ModelGateway } from "../../src/models/model-gateway.js";
const DISCOVERY_PROMPT =
  "Build Horse Tinder for horse owners to browse horses. Two horses Buttercup and Duke should appear in the sample deck.";

/**
 * Override adapters skip the vault, so the test never calls connections.saveKey. A real chat turn still drives discovery,
 * and the swarm event that discovery produced arrives as `swarm.event` on an `events.batch` frame matching `swarm_events`.
 */
interface WireEvent {
  readonly seq: number;
  readonly type: string;
  readonly payload?: unknown;
}

function discoveryGateway(): ModelGateway {
  const complete = async (request: ModelCompletionRequest): Promise<{ text: string }> => {
    if (request.promptId === "opening-review@1") {
      return {
        text: JSON.stringify({
          rubrics: [
            {
              rubric: "opening.1",
              covered: ["purpose"],
              claims: [{ criterion: "product.purpose", kind: "value", value: "Horse matching", evidence: [] }],
              smallest_gap: { criterion: "product.audience", questionId: "Q-audience" },
            },
          ],
          follow_up: null,
          domains: [],
        }),
      };
    }
    if (request.promptId === "batch-resolve@1") {
      return {
        text: JSON.stringify({
          proposals: [
            {
              criterion: "product.audience",
              question: "Q-audience",
              status: "missing",
              basis: null,
              value: null,
              evidence: [],
              rule: null,
              premises: [],
              delegation: null,
              conflict: null,
              missing_detail: "Who is it for?",
            },
          ],
          proposed_gaps: [],
        }),
      };
    }
    if (request.promptId === "clarify@1") {
      return {
        text: JSON.stringify({
          question_id: "Q-audience",
          criterion: "product.audience",
          text: "Who is Horse Tinder for?",
          options: [{ id: "owners", label: "Horse owners", recommended: true }],
          free_text: true,
        }),
      };
    }
    return "{}";
  };
  return createModelGateway({
    providerOverride: { provider: "openai", apiKey: ["sk-", "test", "-swarm-live"].join("") },
    overrideAdapters: {
      discoveryPrimary: { complete },
      discoveryStrongerReviewer: { complete },
    },
  });
}

function findSwarmRow(profile: string, projectId: string, seq: number): { readonly row: { t: string; payload_json: string } | undefined; readonly searched: string[] } {
  const projectsDir = path.join(profile, "projects");
  const searched: string[] = [];
  for (const entry of fs.readdirSync(projectsDir)) {
    const file = path.join(projectsDir, entry, "state.db");
    if (!fs.existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const table = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'swarm_events'").get();
      if (table === undefined) continue;
      searched.push(entry);
      const row = db
        .prepare("SELECT t, payload_json FROM swarm_events WHERE project_id = ? AND seq = ?")
        .get(projectId, seq) as { t: string; payload_json: string } | undefined;
      if (row !== undefined) return { row, searched };
    } finally {
      db.close();
    }
  }
  return { row: undefined, searched };
}

function firstSwarmEvent(daemon: TestDaemon, timeoutMs: number): Promise<WireEvent | undefined> {
  const stream = (async () => {
    for await (const event of daemon.events({ type: "swarm.event", project: "m1" })) {
      return event as WireEvent;
    }
    return undefined;
  })();
  const timeout = new Promise<undefined>((resolve) => {
    setTimeout(() => resolve(undefined), timeoutMs);
  });
  return Promise.race([stream, timeout]);
}

describe("swarm events reach a connected client over the live pipe", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  });

  it("publishes a discovery question as swarm.event {projectId, seq, event} matching the stored swarm_events row", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-swarm-live-"));
    const daemon = await inProcessDaemon({
      profileDir: profile,
      modelGateway: discoveryGateway(),
      simTask: false,
      probeOnStartup: false,
    });
    cleanups.push(async () => {
      await daemon.close();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    await daemon.hello();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-swarm-ws-"));
    // An empty folder that was never a project is created, not opened.
    await daemon.call("project.create", { workspaceDir: workspace, title: "Swarm live" });
    const swarmFrame = firstSwarmEvent(daemon, 10_000);
    await daemon.call("chat.send", { project: "m1", target: null, text: DISCOVERY_PROMPT, clauses: [] }, "oc-swarm-live-1");

    const frame = await swarmFrame;
    expect(frame, "a swarm.event frame arrives on events.batch").toBeDefined();
    const envelope = frame?.payload as { projectId: string; seq: number; event: { t: string } };
    expect(envelope.projectId).toMatch(/^proj-/);
    expect(Number.isInteger(envelope.seq)).toBe(true);
    expect(typeof envelope.event.t).toBe("string");

    const found = findSwarmRow(profile, envelope.projectId, envelope.seq);
    expect(found.row, `swarm row in ${found.searched.join(", ")}`).toBeDefined();
    expect(found.row?.t).toBe(envelope.event.t);
    expect(JSON.parse(found.row?.payload_json ?? "null")).toEqual(envelope.event);
  });
});
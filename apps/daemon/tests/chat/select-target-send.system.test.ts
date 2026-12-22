// covers: AREA-DAEMON-FEAT — chat.send names the pointed-at canvas node in the model prompt
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ModelCompletionRequest } from "@ef-harness/discovery";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { preloadDaemonBundle } from "../../../../packages/test-kit/src/daemon.js";

preloadDaemonBundle();
import { createModelGateway, type ModelGateway } from "../../src/models/model-gateway.js";

const TARGET_LINE = '[Talking about: Canvas node "Postgres service" (id n-7) in db/schema.sql:12]';

const SELECT_TARGET = {
  kind: "canvas_node",
  id: "n-7",
  label: "Postgres service",
  filePath: "db/schema.sql",
  line: 12,
};

/** Valid opening review so the turn finishes on the first model call. Other prompts get an empty object. */
function replyFor(request: ModelCompletionRequest): string {
  if (request.promptId === "opening-review@1") {
    return JSON.stringify({
      rubrics: [
        {
          rubric: "opening.1",
          covered: ["purpose"],
          claims: [{ criterion: "product.purpose", kind: "value", value: "Postgres", evidence: [] }],
          smallest_gap: null,
        },
      ],
      follow_up: null,
      domains: [],
    });
  }
  return "{}";
}

/**
 * Records every discovery prompt. Override adapters skip the vault, so the test never calls connections.saveKey.
 */
function recordingGateway(prompts: string[]): ModelGateway {
  const complete = async (request: ModelCompletionRequest): Promise<{ text: string }> => {
    prompts.push(request.prompt);
    return { text: replyFor(request) };
  };
  return createModelGateway({
    providerOverride: { provider: "openai", apiKey: ["sk-", "test", "-select-target"].join("") },
    overrideAdapters: {
      discoveryPrimary: { complete },
      discoveryStrongerReviewer: { complete },
    },
  });
}

const prompts: string[] = [];
let daemon: TestDaemon;
let profile: string;

beforeAll(async () => {
  // Outside the kit's temp tracker: its afterEach removes tracked folders, and this daemon stays open for both tests.
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-select-target-"));
  daemon = await inProcessDaemon({
    profileDir: profile,
    modelGateway: recordingGateway(prompts),
    probeOnStartup: false,
    simStepMs: 0,
    handshakeMs: 500,
  });
  await daemon.hello();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-select-ws-"));
  // An empty folder that was never a project is created, not opened.
  await daemon.call("project.create", { workspaceDir: workspace, title: "Select target" });
});

afterAll(async () => {
  await daemon?.close();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

it("names the pointed-at Canvas node in the message the model receives", async () => {
  const sent = await daemon.call<{ accepted?: boolean }>("chat.send", {
    project: "m1",
    target: null,
    text: "make this use Postgres",
    clauses: [],
    selectTarget: SELECT_TARGET,
  });
  expect(sent.accepted).toBe(true);
  const named = prompts.filter((prompt) => prompt.includes("make this use Postgres"));
  expect(named.length).toBeGreaterThan(0);
  expect(named.some((prompt) => prompt.includes(TARGET_LINE))).toBe(true);
});

it("still accepts a message without one and does not attach a stale target line to that text", async () => {
  const withTarget = await daemon.call<{ accepted?: boolean }>("chat.send", {
    project: "m1",
    target: null,
    text: "make this use Postgres",
    clauses: [],
    selectTarget: SELECT_TARGET,
  });
  expect(withTarget.accepted).toBe(true);
  const withoutTarget = await daemon.call<{ accepted?: boolean }>("chat.send", {
    project: "m1",
    target: null,
    text: "and add an index",
    clauses: [],
  });
  expect(withoutTarget.accepted).toBe(true);
  const unnamed = prompts.filter((prompt) => prompt.includes("and add an index"));
  expect(unnamed.length).toBeGreaterThan(0);
  expect(unnamed.some((prompt) => prompt.includes("and add an index\n[Talking about:"))).toBe(false);
});

// covers: AREA-DAEMON-FEAT — diagnostics live activity feed
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import {
  LiveActivityBuffer,
  THINKING_TEXT_CAP,
  dispatchLiveActivity,
  type LiveActivityEvent,
} from "../../src/diagnostics/live-activity.js";
import { createModelGateway } from "../../src/models/model-gateway.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0).reverse()) {
    try {
      close();
    } catch {
      // A locked handle is released on the next retry of the temp directory.
    }
  }
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("LiveActivityBuffer", () => {
  it("tracks the five pipeline stages plus coding, caps reasoning, dedupes files, and snapshots", () => {
    let now = 1_000;
    const buffer = new LiveActivityBuffer({ now: () => now });
    const projectId = "proj-live";
    const stages = ["discovery", "spec_expansion", "research", "architecture", "planning"] as const;
    for (const stage of stages) {
      buffer.applyPipelineStage({ projectId, stage, status: "started" });
      now += 1_000;
      buffer.applyPipelineStage({ projectId, stage, status: "complete", elapsedMs: 1_000 });
    }
    buffer.applyEvent({
      type: "model.thinking.started",
      payload: {
        callId: "call-1",
        projectId,
        stage: "architecture",
        role: "planner",
        feature: null,
        label: "Architecture",
        model: "deepseek-flash",
        reasoningEffort: "max",
        startedAt: 2_000,
      },
    });
    buffer.applyEvent({
      type: "model.thinking.delta",
      payload: {
        callId: "call-1",
        projectId,
        stage: "architecture",
        textDelta: "x".repeat(THINKING_TEXT_CAP + 50),
        elapsedMs: 40,
      },
    });
    buffer.applyEvent({
      type: "model.thinking.delta",
      payload: {
        callId: "call-1",
        projectId,
        stage: "architecture",
        textDelta: "more",
        elapsedMs: 80,
      },
    });
    const file = {
      projectId,
      stage: "planning" as const,
      kind: "plan" as const,
      filePath: path.join(tempDir("ef-live-file-"), "master-plan.md"),
      relativePath: ".ef-harness/plans/master-plan.md",
      label: "Master Plan",
      createdAt: 3_000,
    };
    buffer.applyEvent({ type: "artifact.file_created", payload: file });
    buffer.applyEvent({ type: "artifact.file_created", payload: { ...file, label: "Master Plan", createdAt: 4_000 } });

    const snap = buffer.snapshot(projectId);
    expect(snap.stages.map((stage) => stage.stage)).toEqual([
      "discovery",
      "spec_expansion",
      "research",
      "architecture",
      "planning",
      "coding",
    ]);
    expect(snap.stages.filter((stage) => stage.stage !== "coding").every((stage) => stage.status === "completed")).toBe(true);
    expect(snap.stages.find((stage) => stage.stage === "coding")?.status).toBe("pending");
    expect(snap.thinkingBlocks).toHaveLength(1);
    expect(snap.thinkingBlocks[0]?.status).toBe("thinking");
    expect(snap.thinkingBlocks[0]?.reasoningText).toHaveLength(32_000);
    expect(snap.thinkingBlocks[0]?.reasoningText.endsWith("more")).toBe(true);
    expect(snap.createdFiles).toHaveLength(1);
    expect(snap.createdFiles[0]?.createdAt).toBe(4_000);
    expect(snap.projectId).toBe(projectId);

    buffer.reset(projectId);
    expect(buffer.snapshot(projectId).thinkingBlocks).toEqual([]);
    expect(buffer.snapshot(projectId).createdFiles).toEqual([]);
    expect(buffer.snapshot("other").projectId).toBe("other");
  });
});

describe("ModelGateway live thinking", () => {
  it("emits started, throttled redacted deltas, and completed without writing deltas to the outbox", async () => {
    const profileDir = tempDir("ef-live-gw-");
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
    closers.push(() => {
      opened.readers.closeAll();
      opened.telemetry.close();
      opened.project.close();
      opened.broker.close();
    });
    expect(opened.project.mode).toBe("readwrite");

    const buffer = new LiveActivityBuffer({ now: () => 10_000 });
    const ephemeral: string[] = [];
    const persisted: string[] = [];
    const seen: LiveActivityEvent[] = [];
    let nowMs = 10_000;
    const apiKey = "gateway-test-deepseek-key-9901";
    const secret = "sk-supersecretvalue123";

    const gateway = createModelGateway({
      telemetry: opened.telemetry,
      projectId: "proj-live",
      providerOverride: { provider: "deepseek", apiKey },
      now: () => nowMs,
      onActivity: (event, opts) => {
        seen.push(event);
        dispatchLiveActivity({
          event,
          ...(opts ? { opts } : {}),
          projectMode: opened.project.mode,
          buffer,
          persist: (item) => {
            persisted.push(item.type);
            const id = crypto.randomUUID();
            opened.queue.submitOperationSync({
              opId: `outbox-${id}`,
              kind: "append_outbox",
              request: { id, type: item.type },
              execute: () => {
                opened.outbox.appendEvent(
                  {
                    id,
                    type: item.type,
                    subject: "proj-live",
                    rev: 1,
                    payload: item.payload,
                    createdAt: nowMs,
                  },
                  ["ui_projection"],
                );
                return true;
              },
            });
          },
          broadcast: (item) => {
            ephemeral.push(item.type);
          },
        });
      },
      transport: {
        async post() {
          const chunkA = "hello ";
          const chunkB = "world ";
          const chunkC = `${secret} ${apiKey} ${"reasoning ".repeat(12)}`;
          const chunkD = " tail";
          const sse = [
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: chunkA } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: chunkB } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: chunkC } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: chunkD } }] })}`,
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "{\"ok\":true}" }, finish_reason: "stop" }],
              usage: {
                prompt_tokens: 20,
                completion_tokens: 30,
                completion_tokens_details: { reasoning_tokens: 17 },
              },
            })}`,
            "data: [DONE]",
          ].join("\n\n");
          return { status: 200, body: sse };
        },
      },
    });

    const result = await gateway.adapterForRole("discoveryPrimary").completeJson({
      messages: [{ role: "user", text: "Plan the stage" }],
      stage: "architecture",
      activityLabel: "Architecture",
      reasoningEffort: "max",
      taskProfile: { kind: "architecture" },
    });
    expect(result.parsed).toEqual({ ok: true });
    expect(result.model).toBe("deepseek-flash");

    const types = seen.map((event) => event.type);
    expect(types[0]).toBe("model.thinking.started");
    expect(types.at(-1)).toBe("model.thinking.completed");
    const deltas = seen.filter((event) => event.type === "model.thinking.delta");
    const textDeltas = deltas.filter((event) => event.payload.textDelta.length > 0);
    const outputDeltas = deltas.filter((event) => (event.payload.outputChars ?? 0) > 0);
    expect(textDeltas.length).toBe(2);
    expect(outputDeltas.length).toBeGreaterThan(0);
    expect(deltas.length).toBeLessThan(6);
    const combined = textDeltas.map((event) => event.payload.textDelta).join("");
    expect(combined).toContain("hello");
    expect(combined).toContain("tail");
    expect(combined).not.toContain(secret);
    expect(combined).not.toContain(apiKey);
    expect(combined).toMatch(/redacted|REDACTED/i);
    expect(ephemeral.filter((type) => type === "model.thinking.delta")).toHaveLength(deltas.length);
    expect(persisted).not.toContain("model.thinking.delta");
    expect(persisted).toContain("model.thinking.started");
    expect(persisted).toContain("model.thinking.completed");

    const rows = opened.stateDb.prepare("SELECT type FROM outbox").all() as Array<{ type: string }>;
    const storedTypes = rows.map((row) => row.type);
    expect(storedTypes).not.toContain("model.thinking.delta");
    expect(storedTypes).toContain("model.thinking.started");
    expect(storedTypes).toContain("model.thinking.completed");

    const completed = seen.find((event) => event.type === "model.thinking.completed");
    expect(completed?.type === "model.thinking.completed" ? completed.payload : null).toMatchObject({
      stage: "architecture",
      model: "deepseek-flash",
      reasoningEffort: "max",
      status: "completed",
      reasoningTokens: 17,
      outputTokens: 30,
    });
    const snap = buffer.snapshot("proj-live");
    expect(snap.thinkingBlocks[0]?.reasoningText).not.toContain(apiKey);
    expect(snap.thinkingBlocks[0]?.status).toBe("completed");

    nowMs = 12_000;
    const failing = createModelGateway({
      projectId: "proj-live",
      providerOverride: { provider: "deepseek", apiKey },
      now: () => nowMs,
      onActivity: (event) => seen.push(event),
      transport: {
        async post() {
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "", reasoning_content: secret } }],
            }),
          };
        },
      },
    });
    await expect(
      failing.adapterForRole("discoveryPrimary").completeJson({
        messages: [{ role: "user", text: "fail" }],
        stage: "research",
        activityLabel: "Research",
      }),
    ).rejects.toThrow(/empty reply/);
    const failed = [...seen].reverse().find((event) => event.type === "model.thinking.completed");
    expect(failed?.type === "model.thinking.completed" ? failed.payload.status : "").toBe("failed");
    expect(failed?.type === "model.thinking.completed" ? failed.payload.errorMessage : "").not.toContain(secret);
  });
});

describe("the activity timeline of a folder that is gone", () => {
  it("does not make the deleted project folder again", () => {
    const workspace = tempDir("ef-live-gone-");
    const buffer = new LiveActivityBuffer();
    buffer.attachProjectWorkspace("proj-gone", workspace);
    fs.rmSync(workspace, { recursive: true, force: true });
    buffer.applyEvent({
      type: "artifact.file_created",
      payload: { projectId: "proj-gone", stage: "planning", kind: "plan", filePath: path.join(workspace, "a.md"), relativePath: "a.md", label: "A", createdAt: 1 },
    });
    expect(fs.existsSync(workspace)).toBe(false);
  });
});

describe("the activity timeline and git", () => {
  it("stays out of the project's history", () => {
    const workspace = tempDir("ef-live-git-");
    const buffer = new LiveActivityBuffer();
    buffer.attachProjectWorkspace("proj-git", workspace);
    buffer.applyEvent({
      type: "artifact.file_created",
      payload: { projectId: "proj-git", stage: "planning", kind: "plan", filePath: path.join(workspace, "a.md"), relativePath: "a.md", label: "A", createdAt: 1 },
    });
    expect(fs.readFileSync(path.join(workspace, ".ef-harness", ".gitignore"), "utf8")).toContain("activity-timeline.jsonl");
  });
});

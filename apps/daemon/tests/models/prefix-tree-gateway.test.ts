// covers: AREA-CONN — prefix tree gateway reuses the shared prompt prefix
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import type { ChatTransportRequest } from "../../src/chat/send-chat.js";
import { conversationLineageKey, waveLineageKey, defaultLineageKey } from "../../src/models/cache-policy.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { createGatewayCacheHarness, type GatewayCacheHarness } from "../replay/gateway-cache-harness.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const harnesses: GatewayCacheHarness[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function harness(): GatewayCacheHarness {
  const created = createGatewayCacheHarness();
  harnesses.push(created);
  return created;
}

const planner = (h: GatewayCacheHarness) => h.gateway.adapterForRole("planner");
const discovery = (h: GatewayCacheHarness) => h.gateway.adapterForRole("discoveryPrimary");
const systemOf = (call: { body: { messages: ReadonlyArray<{ role: string; content: string }> } }) => call.body.messages[0]!.content;

describe("gateway prefix tree", () => {
  it("lays every call out as preamble, project snapshot, role message, history, volatile", async () => {
    const h = harness();
    h.state.decisions = { "stack.database": "sqlite" };
    await planner(h).completeTurn({
      messages: [
        { role: "user", text: "hello" },
        { role: "assistant", text: "hi" },
        { role: "user", text: "what did we pick?" },
      ],
      snapshot: "project",
      conversation: "chat",
      taskProfile: { kind: "chat" },
    });
    const messages = h.calls[0]!.body.messages;
    expect(messages[0]!.role).toBe("system");
    expect(messages[0]!.content).toContain("You are a model working inside EF Harness");
    expect(messages[0]!.content).toContain('{"decisions":{"stack.database":"sqlite"}}');
    expect(messages[1]!.content).toContain("<role_and_stage_instructions>");
    expect(messages.slice(2).map((m) => m.content)).toEqual(["hello", "hi", "what did we pick?"]);
  });

  it("gives two roles of one project the same system prefix, so the second one hits the first one's cache", async () => {
    const h = harness();
    h.state.decisions = { "stack.database": "sqlite", "auth.method": "email and password", "data.photos": "up to five, resized before storage" };
    await discovery(h).completeTurn({ messages: [{ role: "user", text: "first call of the project" }], snapshot: "project", conversation: "discovery" });
    await planner(h).completeTurn({ messages: [{ role: "user", text: "a chat message" }], snapshot: "project", conversation: "chat" });
    expect(systemOf(h.calls[1]!)).toBe(systemOf(h.calls[0]!));
    // Only the role message differs between them, so the whole system block is a cache hit for the second role
    // (one 64-token block of slack for the cache granularity is all it may lose, and the role message is small).
    expect(h.calls[1]!.hitTokens).toBeGreaterThan(0);
    expect(h.calls[1]!.body.messages[1]!.content).not.toBe(h.calls[0]!.body.messages[1]!.content);
  });

  it("appends a settled decision as a delta after the history instead of rewriting the snapshot", async () => {
    const h = harness();
    h.state.decisions = { "stack.database": "sqlite" };
    const history = [
      { role: "user" as const, text: "first question" },
      { role: "assistant" as const, text: "first answer" },
    ];
    await planner(h).completeTurn({
      messages: [...history, { role: "user", text: "second question" }],
      snapshot: "project",
      conversation: "chat",
    });
    h.state.decisions = { "stack.database": "sqlite", "auth.method": "email" };
    await planner(h).completeTurn({
      messages: [...history, { role: "user", text: "second question" }, { role: "assistant", text: "second answer" }, { role: "user", text: "third question" }],
      snapshot: "project",
      conversation: "chat",
    });
    const [first, second] = h.calls;
    // The baseline in the system block did not change, so nothing before the delta was rewritten.
    expect(systemOf(second!)).toBe(systemOf(first!));
    expect(systemOf(second!)).not.toContain("auth.method");
    const texts = second!.body.messages.map((m) => m.content);
    const deltaAt = texts.findIndex((text) => text.startsWith("<snapshot_delta"));
    expect(deltaAt).toBeGreaterThan(1);
    expect(texts[deltaAt]).toContain('"path":"/decisions/auth.method"');
    // Everything before the delta is byte-identical to the first call, and the delta sits right before the new question.
    expect(texts.slice(0, 5)).toEqual(first!.body.messages.slice(0, 5).map((m) => m.content));
    expect(texts.at(-1)).toBe("third question");
    expect(second!.hitTokens).toBeGreaterThan(0);
  });

  it("leaves the project snapshot out of independent checks that do not ask for it", async () => {
    const h = harness();
    h.state.decisions = { "stack.database": "sqlite" };
    await h.gateway.adapterForRole("discoveryStrongerReviewer").completeJson({
      messages: [{ role: "user", text: "verify this claim" }],
      taskProfile: { kind: "chat" },
    });
    const text = h.calls[0]!.body.messages.map((m) => m.content).join("\n");
    expect(text).not.toContain("<project_snapshot revision=");
    expect(text).not.toContain("sqlite");
    expect(text).toContain("verify this claim");
  });

  it("accepts decision values that contain a date and does not fail the call when the snapshot cannot be read", async () => {
    const h = harness();
    h.state.decisions = { "launch.date": "2026-12-06T09:00:00Z" };
    await planner(h).completeTurn({ messages: [{ role: "user", text: "when?" }], snapshot: "project" });
    expect(systemOf(h.calls[0]!)).toContain("2026-12-06T09:00:00Z");

    const dir = tempDir("ef-prefix-tree");
    dirs.push(dir);
    const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
    const logs: string[] = [];
    const bodies: unknown[] = [];
    const gateway = createModelGateway({
      telemetry,
      projectId: "p",
      providerOverride: { provider: "deepseek", apiKey: "k1-unreadable-snapshot-0001" },
      resolveProjectSnapshot: () => {
        throw new Error("state db closed");
      },
      onLog: (_level, msg) => logs.push(msg),
      transport: {
        async post(request: ChatTransportRequest) {
          bodies.push(JSON.parse(request.body));
          return { status: 200, body: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) };
        },
      },
    });
    await gateway.adapterForRole("planner").completeTurn({ messages: [{ role: "user", text: "hi" }], snapshot: "project" });
    telemetry.close();
    expect(bodies).toHaveLength(1);
    expect(logs).toContain("model.project_snapshot_unavailable");
  });
});

describe("lineage keys", () => {
  it("shares one key between the roles that read a project's conversation, and one per wave", () => {
    expect(defaultLineageKey("p1", "discoveryPrimary")).toBe(conversationLineageKey("p1"));
    expect(defaultLineageKey("p1", "discoveryStrongerReviewer")).toBe(conversationLineageKey("p1"));
    expect(defaultLineageKey("p1", "planner")).toBe(conversationLineageKey("p1"));
    expect(defaultLineageKey("p1", "architect")).toBe("p1:architect");
    expect(defaultLineageKey("p2", "planner")).not.toBe(defaultLineageKey("p1", "planner"));
    expect(waveLineageKey("p1", "w3")).toBe("p1:wave:w3");
  });

  it("sends the shared key to OpenAI for discovery and chat, so they are routed to one cache", async () => {
    const dir = tempDir("ef-prefix-tree");
    dirs.push(dir);
    const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
    const keys: Array<[string, unknown]> = [];
    let current = "";
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-l",
      providerOverride: { provider: "openai", apiKey: "k1-lineage-openai-0001" },
      transport: {
        async post(request: ChatTransportRequest) {
          keys.push([current, (JSON.parse(request.body) as Record<string, unknown>).prompt_cache_key]);
          return { status: 200, body: JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) };
        },
      },
    });
    for (const role of ["discoveryPrimary", "planner", "discoveryStrongerReviewer", "architect"] as const) {
      current = role;
      await gateway.adapterForRole(role).completeTurn({ messages: [{ role: "user", text: "hi" }] });
    }
    telemetry.close();
    expect(keys).toEqual([
      ["discoveryPrimary", "proj-l:conversation"],
      ["planner", "proj-l:conversation"],
      ["discoveryStrongerReviewer", "proj-l:conversation"],
      ["architect", "proj-l:architect"],
    ]);
  });
});

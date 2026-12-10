import { describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

// BUG-041: chat.send does not report token usage, so the finish part must not claim a false 0.

const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

function fakeClient(): HarnessdClient {
  const call = vi.fn(async (method: string) => {
    if (method === "projects.summary") {
      return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
    }
    if (method === "chat.send") return { accepted: true, reply: "ok" };
    return {};
  });
  return {
    connected: true,
    sequence: 1,
    projectScope: null,
    call,
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  } as unknown as HarnessdClient;
}

/** Runs one user message through the brain model and returns the stream's finish part. */
async function finishPartOf(): Promise<{ type: string; usage?: unknown }> {
  const client = fakeClient();
  const projects = new ProjectMap(client, "/repo", noopLog);
  const turns = new EfTurns(client, projects, memoryStorage(), noopLog);
  const model = new HarnessdBrainModel("brain", client, turns, noopLog);
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    headers: { "x-opencode-session-id": "ses-1" },
  });
  const reader = stream.getReader();
  let finish: { type: string; usage?: unknown } | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((value as { type?: string }).type === "finish") finish = value as { type: string; usage?: unknown };
  }
  if (!finish) throw new Error("no finish part");
  return finish;
}

describe("the finish part's usage (BUG-041)", () => {
  it("leaves every token count undefined instead of reporting 0", async () => {
    const finish = await finishPartOf();
    const usage = finish.usage as {
      inputTokens: Record<string, unknown>;
      outputTokens: Record<string, unknown>;
    };

    expect(finish.type).toBe("finish");
    for (const value of [...Object.values(usage.inputTokens), ...Object.values(usage.outputTokens)]) {
      expect(value).toBeUndefined();
    }
  });
});

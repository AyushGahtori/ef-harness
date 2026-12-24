import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import {
  EfChatActions,
  FORK_SYNTHETIC_NOTE,
  KEEP_FEATURE_OPTION,
  UNDO_FEATURE_OPTION,
} from "../src/server/chat-actions.js";
import { CoexistenceGuard } from "../src/server/coexistence.js";
import { registerCommands, type CommandInvocation } from "../src/server/commands.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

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

function fakeClient(handler: (method: string, params: Record<string, unknown>) => unknown): HarnessdClient {
  return {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => handler(method, params)),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  } as unknown as HarnessdClient;
}

describe("CoexistenceGuard", () => {
  it("blocks Quick Solo editing tools inside active EF write scopes from board.snapshot", () => {
    const guard = new CoexistenceGuard(path.resolve("/repo"));
    guard.onDaemonEvent({
      seq: 1,
      type: "board.snapshot",
      payload: {
        tasks: [
          { id: "T-10", status: "running", writeScope: ["apps/web/src/**"] },
          { id: "T-11", status: "done", writeScope: ["packages/done/**"] },
        ],
      },
    });

    expect(() =>
      guard.checkToolExecution({
        sessionID: "solo-1",
        tool: "edit",
        args: { filePath: path.resolve("/repo/apps/web/src/App.tsx") },
        isEfSession: false,
      }),
    ).toThrow(/Quick Solo edit blocked/);

    // Outside active scope is allowed
    expect(() =>
      guard.checkToolExecution({
        sessionID: "solo-1",
        tool: "edit",
        args: { filePath: path.resolve("/repo/packages/done/index.ts") },
        isEfSession: false,
      }),
    ).not.toThrow();

    // EF session is allowed
    expect(() =>
      guard.checkToolExecution({
        sessionID: "ef-1",
        tool: "write",
        args: { filePath: "apps/web/src/App.tsx" },
        isEfSession: true,
      }),
    ).not.toThrow();

    // Non-editing tool is allowed
    expect(() =>
      guard.checkToolExecution({
        sessionID: "solo-1",
        tool: "read",
        args: { filePath: "apps/web/src/App.tsx" },
        isEfSession: false,
      }),
    ).not.toThrow();
  });
});

describe("/promote command", () => {
  it("switches to EF agent and forwards promoted prompt to chat.send", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const client = fakeClient((method, params) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "chat.send") {
        return { reply: "Promoted into EF feature.", turnId: "turn-1" };
      }
      return {};
    });
    const projects = new ProjectMap(client, "/repo", noopLog);
    const turns = new EfTurns(client, projects, memoryStorage(), noopLog);
    const commands = new Map<string, (input: CommandInvocation) => Promise<void>>();
    const spoken: Array<{ sessionID: string; text: string }> = [];
    const switched: string[] = [];

    registerCommands(
      {
        add: (def) => {
          commands.set(def.name, def.execute);
        },
      },
      {
        client,
        turns,
        log: noopLog,
        ensureProject: (sessionID) => projects.ensureOpen(sessionID),
        speak: async (sessionID, outcome) => {
          spoken.push({ sessionID, text: outcome.text });
        },
        switchToEfAgent: async (sessionID) => {
          switched.push(sessionID);
        },
      },
    );

    const promote = commands.get("promote");
    expect(promote).toBeDefined();
    await promote!({ sessionID: "ses-solo", prompt: "Add billing settings page" });

    expect(switched).toEqual(["ses-solo"]);
    expect(calls.some((c) => c.method === "chat.send" && c.params.text === "Add billing settings page")).toBe(true);
    expect(spoken).toEqual([{ sessionID: "ses-solo", text: "Promoted into EF feature." }]);
  });
});

describe("EfChatActions", () => {
  it("handles fork, revert, move, archive, delete, and export/import", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const client = fakeClient((method, params) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "portability.export") {
        return { version: 1, project: { projectId: "proj-1", workspaceDir: "/repo" }, links: [] };
      }
      if (method === "portability.import") {
        return { projectId: "proj-1", restoredLinks: 1 };
      }
      return { ok: true };
    });

    const projects = new ProjectMap(client, "/repo", noopLog);
    projects.setOpenCodeProjectId("oc-proj-1");
    await projects.ensureOpen("ses-ef-1", "WI-42");
    expect(projects.hasSession("ses-ef-1")).toBe(true);
    expect(projects.workItemFor("ses-ef-1")).toBe("WI-42");
    expect(calls.some((c) => c.method === "links.put" && c.params.workItemId === "WI-42" && c.params.role === "thread")).toBe(true);

    const switched: Array<{ sessionID: string; agent: string }> = [];
    const synthetics: Array<{ sessionID: string; text: string }> = [];
    const createdForms: Array<Record<string, unknown>> = [];
    let formCounter = 0;

    const actions = new EfChatActions(
      client,
      projects,
      {
        switchAgent: async (input) => switched.push(input),
        synthetic: async (input) => synthetics.push({ sessionID: input.sessionID, text: input.text }),
        form: {
          create: async (input) => {
            formCounter += 1;
            const created = { id: `form-${formCounter}`, ...input };
            createdForms.push(created);
            return created;
          },
        },
        export: async ({ sessionID }) => ({ id: sessionID, messages: [] }),
        import: async () => ({ id: "ses-ef-imported" }),
      },
      noopLog,
    );

    // 1. fork
    await actions.onHostEvent({ type: "session.forked", sessionID: "ses-forked", parentID: "ses-ef-1" });
    expect(switched).toEqual([{ sessionID: "ses-forked", agent: "build" }]);
    expect(synthetics).toEqual([{ sessionID: "ses-forked", text: FORK_SYNTHETIC_NOTE }]);
    expect(projects.hasSession("ses-forked")).toBe(false);

    // 2. revert -> Form offering EF Undo
    await actions.onHostEvent({ type: "session.reverted", sessionID: "ses-ef-1", featureId: "feat-1" });
    expect(createdForms.at(-1)?.title).toBe("EF Undo");
    await actions.onHostEvent({ type: "form.replied", formID: "form-1", answer: { decision: UNDO_FEATURE_OPTION } });
    expect(calls.some((c) => c.method === "undo.execute" && c.params.featureId === "feat-1")).toBe(true);

    // 2b. revert keep option does not undo
    await actions.onHostEvent({ type: "session.reverted", sessionID: "ses-ef-1", featureId: "feat-2" });
    await actions.onHostEvent({ type: "form.replied", formID: "form-2", answer: { decision: KEEP_FEATURE_OPTION } });
    expect(calls.some((c) => c.method === "undo.execute" && c.params.featureId === "feat-2")).toBe(false);

    // 3. move -> Form blocking move
    await actions.onHostEvent({ type: "session.moved", sessionID: "ses-ef-1" });
    expect(createdForms.at(-1)?.title).toBe("Move blocked for EF session");

    // 4. export / import
    const bundle = await actions.exportBundle("ses-ef-1");
    expect(bundle.version).toBe(1);
    const imported = await actions.importBundle(bundle, "/repo");
    expect(imported.sessionID).toBe("ses-ef-imported");
    expect(calls.some((c) => c.method === "portability.import")).toBe(true);

    // 5. archive / unarchive
    await actions.onHostEvent({ type: "session.archived", sessionID: "ses-ef-1" });
    expect(calls.some((c) => c.method === "project.archive" && c.params.projectId === "proj-1")).toBe(true);

    // 6. delete -> links.delete preserving state.db
    projects.noteSession("ses-ef-1");
    await actions.onHostEvent({ type: "session.deleted", sessionID: "ses-ef-1" });
    expect(calls.some((c) => c.method === "links.delete" && c.params.opencodeSessionId === "ses-ef-1")).toBe(true);
    expect(projects.hasSession("ses-ef-1")).toBe(false);
  });
});

describe("Cross-process resume offset in EfTurns & HarnessdBrainModel", () => {
  it("passes resumeFrom on chat.send and streams only the remainder", async () => {
    const fullText = "Hello world from EF Harness!";
    const client = fakeClient((method, params) => {
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "chat.send") {
        const resume = params.resumeFrom as { turnId: string; offset: number } | undefined;
        if (resume) {
          return {
            turnId: resume.turnId,
            reply: fullText.slice(resume.offset),
            resumedFromOffset: resume.offset,
          };
        }
        return { turnId: "turn-99", reply: fullText };
      }
      return {};
    });

    const projects = new ProjectMap(client, "/repo", noopLog);
    const turns = new EfTurns(client, projects, memoryStorage(), noopLog);
    const model = new HarnessdBrainModel("brain", client, turns, noopLog);

    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Build an app" }] }],
      headers: {
        "x-opencode-session-id": "ses-resume-1",
        "x-ef-resume-turn-id": "turn-99",
        "x-ef-resume-offset": "12",
      },
    });

    const reader = stream.getReader();
    const deltas: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as { type?: string; delta?: string };
      if (chunk.type === "text-delta" && typeof chunk.delta === "string") deltas.push(chunk.delta);
    }

    expect(deltas.join("")).toBe("from EF Harness!");
  });
});

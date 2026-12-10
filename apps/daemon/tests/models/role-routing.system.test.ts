// covers: AREA-CONN — role routing picks the model for each role
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db";
import {
  GATEWAY_ROLES,
  PLANNING_GATEWAY_ROLES,
  createModelGateway,
  defaultRoleModelsForProvider,
  type GatewayRole,
} from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { tempDir } from "@ef-harness/test-kit";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const NEW_ROLES: GatewayRole[] = ["architect", "featurePlanner", "taskAuthor", "narrativeWriter"];

function capture(options: Partial<Parameters<typeof createModelGateway>[0]> = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  const gateway = createModelGateway({
    projectId: "proj-roles",
    providerOverride: { provider: "deepseek", apiKey: ["role", "routing", "key", "4410"].join("-") },
    transport: {
      async post(request) {
        bodies.push(JSON.parse(request.body) as Record<string, unknown>);
        return {
          status: 200,
          body: JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          }),
        };
      },
    },
    ...options,
  });
  return { gateway, bodies };
}

describe("Q10 role routing", () => {
  it("lists the four planning roles", () => {
    for (const role of NEW_ROLES) expect(GATEWAY_ROLES).toContain(role);
    expect([...PLANNING_GATEWAY_ROLES].sort()).toEqual([...NEW_ROLES].sort());
  });

  it("DeepSeek: planning roles use v4-pro; worker, discovery and research roles stay on flash", () => {
    const roles = defaultRoleModelsForProvider("deepseek");
    for (const role of NEW_ROLES) expect(roles[role]).toBe("deepseek-v4-pro");
    expect(roles.worker).toBe("deepseek-flash");
    expect(roles.discoveryPrimary).toBe("deepseek-flash");
    expect(roles.planner).toBe("deepseek-flash");
  });

  it("other providers map the new roles to their planner model", () => {
    for (const provider of ["openai", "openrouter", "anthropic", "gemini", "custom"] as const) {
      const roles = defaultRoleModelsForProvider(provider);
      for (const role of NEW_ROLES) expect(roles[role], `${provider}.${role}`).toBe(roles.planner);
    }
  });

  it("sends deepseek-v4-pro with the role's effort, and a patch repair at low effort", async () => {
    const { gateway, bodies } = capture();
    const ask = (role: GatewayRole, kind: "architecture" | "planning" | "patch_repair") =>
      gateway.completeRoleTurn(role, {
        messages: [{ role: "user", text: "go" }],
        expectJson: true,
        taskProfile: { kind },
      });
    await ask("architect", "architecture");
    await ask("featurePlanner", "planning");
    await ask("taskAuthor", "planning");
    await ask("narrativeWriter", "planning");
    await ask("architect", "patch_repair");
    await ask("worker", "planning");
    expect(bodies.map((body) => body.model)).toEqual([
      "deepseek-v4-pro",
      "deepseek-v4-pro",
      "deepseek-v4-pro",
      "deepseek-v4-pro",
      "deepseek-v4-pro",
      "deepseek-flash",
    ]);
    expect(bodies.slice(0, 5).map((body) => body.reasoning_effort)).toEqual(["max", "max", "high", "high", "low"]);
  });

  it("a per-role override wins, a settings override is read, and a failing settings read is ignored", async () => {
    const fixed = capture({ roleModels: { architect: "my-architect" } });
    await fixed.gateway.completeRoleTurn("architect", { messages: [{ role: "user", text: "go" }], expectJson: true });
    expect(fixed.bodies[0]?.model).toBe("my-architect");

    const fromSettings = capture({ roleModelSettings: () => ({ taskAuthor: "settings-author" }) });
    await fromSettings.gateway.completeRoleTurn("taskAuthor", { messages: [{ role: "user", text: "go" }], expectJson: true });
    expect(fromSettings.bodies[0]?.model).toBe("settings-author");

    const broken = capture({
      roleModelSettings: () => {
        throw new Error("settings store unavailable");
      },
    });
    await broken.gateway.completeRoleTurn("taskAuthor", { messages: [{ role: "user", text: "go" }], expectJson: true });
    expect(broken.bodies[0]?.model).toBe("deepseek-v4-pro");
    expect(broken.gateway.routingSummary().roles.taskAuthor).toBe("deepseek-v4-pro");
  });

  it("the architecture stage asks for the architect role", () => {
    const rootDir = tempDir("ef-roles");
    dirs.push(rootDir);
    const stateDb = openProjectStateDb({ projectId: "proj", rootDir });
    try {
      const asked: string[] = [];
      const stage = Object.create(ArchitectureStage.prototype) as Record<string, unknown>;
      stage.modelGateway = {
        adapterForRole: (role: string) => {
          asked.push(role);
          return {};
        },
        sessions: () => undefined,
      };
      stage.stateDb = stateDb;
      stage.now = () => 1;
      (stage as unknown as { resolveModel(o: undefined, p: string, r: string): unknown }).resolveModel(undefined, "proj", "rev");
      expect(asked).toEqual(["architect"]);
    } finally {
      stateDb.close();
    }
  });
});

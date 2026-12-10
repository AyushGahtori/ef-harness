// covers: AREA-INTAKE — discovery controller advances each starter prompt in order
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DiscoverySnapshotSectionSchema } from "@ef-harness/shared-contracts";
import { gitRepo, inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { buildDiscoveryCompletion } from "../chat/discovery-double.js";

function applyFastGitEnv(gitConfigFile: string): void {
  fs.writeFileSync(gitConfigFile, "");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitConfigFile;
  process.env.GIT_CONFIG_COUNT = "4";
  process.env.GIT_CONFIG_KEY_0 = "gc.auto";
  process.env.GIT_CONFIG_VALUE_0 = "0";
  process.env.GIT_CONFIG_KEY_1 = "maintenance.auto";
  process.env.GIT_CONFIG_VALUE_1 = "false";
  process.env.GIT_CONFIG_KEY_2 = "core.fsync";
  process.env.GIT_CONFIG_VALUE_2 = "none";
  process.env.GIT_CONFIG_KEY_3 = "core.fscache";
  process.env.GIT_CONFIG_VALUE_3 = "true";
}

const daemonFast = {
  probeOnStartup: false,
  simTask: false,
  simStepMs: 0,
  handshakeMs: 500,
} as const;

describe("discovery system core", () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-discovery-system-"));
  let workspaceDir: string;
  let gitConfigDir: string;
  let roundDaemon: TestDaemon | undefined;
  let roundProjectId = "";
  const promptIds: string[] = [];

  beforeAll(() => {
    gitConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-discovery-git-"));
    applyFastGitEnv(path.join(gitConfigDir, "gitconfig"));
    process.env.EF_HARNESS_PROBE_ON_STARTUP = "0";

    const repo = gitRepo("empty");
    workspaceDir = path.join(profile, "workspaces", "horse-tinder");
    fs.mkdirSync(path.dirname(workspaceDir), { recursive: true });
    fs.cpSync(repo.dir, workspaceDir, { recursive: true });
  });

  afterAll(async () => {
    await roundDaemon?.close().catch(() => undefined);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    fs.rmSync(gitConfigDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });

  it("project.create persists across a daemon restart", async () => {
    const first = await inProcessDaemon({
      profileDir: profile,
      diffNote: "discovery system journey",
      ...daemonFast,
    });
    try {
      await first.hello();
      const created = (await first.call("project.create", {
        workspaceDir,
        title: "Horse Tinder",
        workItemId: "WI-HT-SYS",
      })) as { project: { projectId: string; workItemId: string; title: string } };

      expect(created.project.workItemId).toBe("WI-HT-SYS");
      expect(created.project.title).toBe("Horse Tinder");
      expect(fs.existsSync(path.join(workspaceDir, ".git"))).toBe(true);
      await first.close();

      const gateway = createModelGateway({
        providerOverride: { provider: "openai", apiKey: "sk-test" },
        overrideAdapters: {
          discoveryPrimary: {
            async complete(request) {
              promptIds.push(request.promptId);
              return { text: buildDiscoveryCompletion(request.prompt) };
            },
          },
          discoveryStrongerReviewer: {
            async complete(request) {
              promptIds.push(request.promptId);
              return { text: buildDiscoveryCompletion(request.prompt) };
            },
          },
        },
      });

      const second = await inProcessDaemon({
        profileDir: profile,
        modelGateway: gateway,
        diffNote: "discovery system restart",
        ...daemonFast,
      });
      await second.hello();
      const opened = (await second.call("project.open", { workspaceDir })) as {
        project: { projectId: string; workItemId: string; title: string };
      };
      expect(opened.project.projectId).toBe(created.project.projectId);
      expect(opened.project.workItemId).toBe("WI-HT-SYS");
      expect(opened.project.title).toBe("Horse Tinder");

      roundDaemon = second;
      roundProjectId = opened.project.projectId;
    } finally {
      await first.close().catch(() => undefined);
    }
  });

  it("a discovery round completes", async () => {
    if (!roundDaemon || !roundProjectId) throw new Error("discovery round requires the persistence journey daemon");
    const chatRes = (await roundDaemon.call("chat.send", {
      project: roundProjectId,
      target: null,
      text: "Build a small web app for horse owners.",
      clauses: [],
    })) as { accepted: boolean };
    expect(chatRes.accepted).toBe(true);

    const snap = (await roundDaemon.call("snapshot.get", { project: roundProjectId })) as {
      sections: { discovery: unknown };
    };
    const discovery = DiscoverySnapshotSectionSchema.parse(snap.sections.discovery);
    expect(discovery.openingReview).not.toBeNull();
    expect(promptIds).toContain("opening-review@1");
    expect(promptIds).toContain("batch-resolve@1");
    expect(promptIds).toContain("clarify@1");
  });
});
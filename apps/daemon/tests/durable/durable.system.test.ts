// covers: AREA-DB — events/links on a live daemon and three-project isolation
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TelemetryDb } from "@ef-harness/db";
import { fakeProject, inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createModelGateway, type ModelGateway } from "../../src/models/model-gateway.js";
import { uniqueSocket } from "./support.js";

function outboxRows(profile: string): Array<{ seq: number; project_id: string | null }> {
  const db = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT o.seq AS seq, p.project_id AS project_id FROM outbox o LEFT JOIN outbox_project p ON p.seq = o.seq ORDER BY o.seq")
      .all() as Array<{ seq: number; project_id: string | null }>;
  } finally {
    db.close();
  }
}

function stateDbOf(profile: string, projectId: string): string {
  return path.join(profile, "projects", projectId, "state.db");
}

function turnOps(profile: string, projectId: string): string[] {
  const db = new DatabaseSync(stateDbOf(profile, projectId), { readOnly: true });
  try {
    return (db.prepare("SELECT op_id, role, status FROM chat_turns ORDER BY seq").all() as Array<{
      op_id: string | null;
      role: string;
      status: string;
    }>).map((row) => `${row.op_id ?? "-"}:${row.role}:${row.status}`);
  } finally {
    db.close();
  }
}

function claimOps(profile: string, projectId: string): string[] {
  const db = new DatabaseSync(stateDbOf(profile, projectId), { readOnly: true });
  try {
    return (db.prepare("SELECT op_id, kind FROM run_claims ORDER BY started_at, id").all() as Array<{
      op_id: string | null;
      kind: string;
    }>).map((row) => `${row.op_id ?? "-"}:${row.kind}`);
  } finally {
    db.close();
  }
}

function gatewayFor(profile: string): ModelGateway {
  const telemetry = TelemetryDb.open({ filePath: path.join(profile, "telemetry-loopback.db") });
  return createModelGateway({
    telemetry,
    projectId: "m1",
    providerOverride: { provider: "openai", apiKey: "sk-test" },
  });
}

function applyCheapGitEnv(gitconfig: string): void {
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitconfig;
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

describe("durable system core (in-process harnessd)", () => {
  let profile: string;
  let pipe: string;
  let daemon: TestDaemon;
  let gitConfigDir: string;
  const saved = {
    gitNosystem: process.env.GIT_CONFIG_NOSYSTEM,
    gitGlobal: process.env.GIT_CONFIG_GLOBAL,
    gitCount: process.env.GIT_CONFIG_COUNT,
    gitKey0: process.env.GIT_CONFIG_KEY_0,
    gitVal0: process.env.GIT_CONFIG_VALUE_0,
    gitKey1: process.env.GIT_CONFIG_KEY_1,
    gitVal1: process.env.GIT_CONFIG_VALUE_1,
    gitKey2: process.env.GIT_CONFIG_KEY_2,
    gitVal2: process.env.GIT_CONFIG_VALUE_2,
    gitKey3: process.env.GIT_CONFIG_KEY_3,
    gitVal3: process.env.GIT_CONFIG_VALUE_3,
    probeOnStartup: process.env.EF_HARNESS_PROBE_ON_STARTUP,
  };

  async function bootShared(): Promise<void> {
    daemon = await inProcessDaemon({
      profileDir: profile,
      pipePath: pipe,
      modelGateway: gatewayFor(profile),
      simTask: false,
      probeOnStartup: false,
      simStepMs: 0,
      handshakeMs: 500,
      idleMs: 120_000,
      diffNote: "durable system core",
    });
    await daemon.hello();
  }

  beforeAll(async () => {
    gitConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gitcfg-durable-"));
    const gitconfig = path.join(gitConfigDir, "gitconfig");
    fs.writeFileSync(gitconfig, "");
    applyCheapGitEnv(gitconfig);
    process.env.EF_HARNESS_PROBE_ON_STARTUP = "0";

    profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-durable-sys-"));
    pipe = uniqueSocket("durable-sys");
    await bootShared();
  }, 60_000);

  afterAll(async () => {
    if (daemon) await daemon.close().catch(() => undefined);
    if (profile) {
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      } catch {
        // ignore Windows sqlite handle races on cleanup
      }
    }
    const restore = (key: keyof typeof saved, envKey: string) => {
      const value = saved[key];
      if (value === undefined) delete process.env[envKey];
      else process.env[envKey] = value;
    };
    restore("gitNosystem", "GIT_CONFIG_NOSYSTEM");
    restore("gitGlobal", "GIT_CONFIG_GLOBAL");
    restore("gitCount", "GIT_CONFIG_COUNT");
    restore("gitKey0", "GIT_CONFIG_KEY_0");
    restore("gitVal0", "GIT_CONFIG_VALUE_0");
    restore("gitKey1", "GIT_CONFIG_KEY_1");
    restore("gitVal1", "GIT_CONFIG_VALUE_1");
    restore("gitKey2", "GIT_CONFIG_KEY_2");
    restore("gitVal2", "GIT_CONFIG_VALUE_2");
    restore("gitKey3", "GIT_CONFIG_KEY_3");
    restore("gitVal3", "GIT_CONFIG_VALUE_3");
    restore("probeOnStartup", "EF_HARNESS_PROBE_ON_STARTUP");
    if (gitConfigDir) {
      try {
        fs.rmSync(gitConfigDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
      } catch {
        // ignore
      }
    }
  }, 60_000);

  it("three projects keep separate registries and foreground switches", async () => {
    const projects = await Promise.all(
      [0, 1, 2].map(async (index) => {
        const workspaceDir = fakeProject(`durable-sys-${String(index)}`);
        const created = (await daemon.call("project.create", { workspaceDir, title: `App ${String(index)}` })) as {
          project: { projectId: string };
        };
        expect(fs.existsSync(stateDbOf(profile, created.project.projectId))).toBe(true);
        return created.project.projectId;
      }),
    );
    expect(new Set(projects).size).toBe(3);

    for (const target of projects) {
      const switched = (await daemon.call("projects.setForeground", { projectId: target })) as { foregroundProjectId: string };
      expect(switched.foregroundProjectId).toBe(target);
      const snapshot = (await daemon.call("snapshot.get", {})) as { sections: { project: { projectId: string } | null } };
      expect(snapshot.sections.project?.projectId).toBe(target);
    }

    for (const projectId of projects) {
      expect(turnOps(profile, projectId)).toEqual([]);
      expect(claimOps(profile, projectId)).toEqual([]);
    }
  });

  it("restart recovers persisted links and a live events subscription", async () => {
    const tailSeq = outboxRows(profile).at(-1)?.seq ?? 0;
    const put = (params: Record<string, unknown>) =>
      daemon.call("links.put", params) as Promise<{ status: string; link: { efProjectId: string } | null }>;
    const base = { opencodeProjectId: "oc-proj-sys", opencodeSessionId: "ses_sys", efProjectId: "proj-sys-a", role: "primary" };
    expect((await put(base)).status).toBe("created");
    expect((await put(base)).status).toBe("unchanged");
    expect((await put({ ...base, efProjectId: "proj-sys-b" })).status).toBe("conflict");
    expect((await put({ ...base, efProjectId: "proj-sys-b", replace: true })).status).toBe("replaced");
    expect((await put({ ...base, role: "thread", workItemId: "wi-sys-2", efProjectId: "proj-sys-a" })).status).toBe("created");

    await daemon.close();
    await bootShared();

    const links = (await daemon.call("links.get", { opencodeSessionId: "ses_sys" })) as {
      links: Array<{ efProjectId: string; role: string }>;
    };
    const efIds = links.links.map((row) => row.efProjectId).sort();
    expect(efIds).toEqual(["proj-sys-a", "proj-sys-b"].sort());
    const sub = (await daemon.call("events.subscribe", { project: "m1", since_seq: tailSeq })) as { status: string; from_seq: number };
    expect(sub.status).toBe("live");
    expect(sub.from_seq).toBe(tailSeq);
  });
});


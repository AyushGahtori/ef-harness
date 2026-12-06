import type { EfStatus, PanelId } from "../rpc.js";
import { PANELS } from "../rpc.js";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { startBuild } from "./plan-flow.js";
import type { ProjectMap } from "./project-map.js";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const opId = (name: string): string => `gui-${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export interface RpcHandlerPorts {
  readonly client: HarnessdClient;
  readonly projects: ProjectMap;
  readonly log: PluginLog;
  readonly directory: string;
  /** Opens (or finds) this folder's EF project; the session id is a stand-in when the GUI asks before any turn. */
  ensureProject(): Promise<unknown>;
  emitOpenPanel(panel: PanelId): Promise<void>;
}

/**
 * The server side of `EfRpc` (src/rpc.ts). Every handler acts on this instance's folder: the harnessd calls carry
 * the folder's `projectId` through `HarnessdClient.projectScope`.
 */
export function createRpcHandlers(ports: RpcHandlerPorts) {
  const { client } = ports;
  const status = async (): Promise<EfStatus> => {
    const base: EfStatus = {
      connected: client.connected,
      directory: ports.directory,
      projectId: ports.projects.projectId,
      title: ports.projects.project?.title ?? null,
      phase: ports.projects.project?.phase ?? null,
      workers: 0,
      needsYou: 0,
      spentMicroUsd: null,
      building: false,
      sequence: client.sequence,
    };
    if (!client.connected || base.projectId === null) return base;
    try {
      const summary = rec(await client.call("projects.summary", {}, { timeoutMs: 15_000 }));
      const rows = Array.isArray(summary.projects) ? summary.projects.map(rec) : [];
      const row = rows.find((candidate) => candidate.projectId === base.projectId);
      if (!row) return base;
      return {
        ...base,
        title: typeof row.title === "string" ? row.title : base.title,
        phase: typeof row.phase === "string" ? row.phase : base.phase,
        workers: typeof row.workers === "number" ? row.workers : 0,
        needsYou: typeof row.needsYou === "number" ? row.needsYou : 0,
        spentMicroUsd: typeof row.spentMicroUsd === "number" ? row.spentMicroUsd : null,
        building: row.building === true,
      };
    } catch (error) {
      ports.log("rpc.status_failed", { error: String(error) });
      return base;
    }
  };

  return {
    status,
    snapshot: async () => {
      await ports.ensureProject();
      return client.call("snapshot.get", {}, { timeoutMs: 30_000 });
    },
    projects: () => client.call("projects.summary", {}, { timeoutMs: 30_000 }),
    setForeground: async () => {
      await ports.ensureProject();
      const projectId = ports.projects.projectId;
      if (projectId === null) return { foregroundProjectId: null };
      return client.call("projects.setForeground", { projectId });
    },
    openPanel: async (input: unknown) => {
      const panel = rec(input).panel;
      if (typeof panel !== "string" || !(PANELS as readonly string[]).includes(panel)) {
        throw new Error(`unknown panel: ${String(panel)}`);
      }
      await ports.emitOpenPanel(panel as PanelId);
      return { opened: panel };
    },
    roleModels: () => client.call("models.roles.get", {}),
    setRoleModels: (input: unknown) => client.call("models.roles.set", { roles: rec(input).roles ?? {} }),
    saveKey: async (input: unknown) => {
      const record = rec(input);
      const provider = record.provider;
      const rawKey = record.rawKey;
      if (typeof provider !== "string" || typeof rawKey !== "string" || rawKey.trim().length === 0) {
        throw new Error("provider and rawKey are required");
      }
      const label = typeof record.label === "string" && record.label.trim().length > 0 ? record.label.trim() : `${provider} key`;
      const result = rec(
        await client.call("connections.saveKey", { projectId: ports.projects.projectId ?? "m1", label, rawKey: rawKey.trim(), provider }),
      );
      // Only the outcome goes back to the window: never the key, never a vault reference.
      return { outcome: typeof result.outcome === "string" ? result.outcome : "unknown" };
    },
    approvePlan: async () => {
      await ports.ensureProject();
      return startBuild(client);
    },
    buildControl: async (input: unknown) => {
      await ports.ensureProject();
      const action = rec(input).action;
      if (action === "pause") return client.call("build.pauseAll", {}, { opId: opId("pause") });
      if (action === "stop") return client.call("build.stop", {}, { opId: opId("stop") });
      if (action === "resume") return client.call("build.resume", { action: "Resume" }, { timeoutMs: 120_000 });
      throw new Error(`unknown build action: ${String(action)}`);
    },
  };
}

/** Events that change what the header slot shows; each one schedules a `status` push. */
export function changesStatus(event: HarnessdEvent): boolean {
  return (
    event.type.startsWith("pipeline.") ||
    event.type.startsWith("build.") ||
    event.type === "discovery.card" ||
    event.type === "spend.updated" ||
    event.type === "task.parked" ||
    event.type.startsWith("recovery.")
  );
}

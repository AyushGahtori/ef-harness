import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb } from "@ef-harness/db";
import { bundledMinGitPath } from "@ef-harness/git-engine";
import { HiddenCheckPoolStore } from "@ef-harness/planner";
import { AllowancePacingController } from "@ef-harness/providers";
import { effects } from "@ef-harness/ship-deploy";
import { reentry } from "@ef-harness/steering";
import {
  PressureHysteresisStateMachine,
  ThreePoolCapacityScheduler,
  WindowsDpapiSecretsVault,
} from "@ef-harness/governor";
import {
  broker,
  portabilityDependencySeams,
  portabilityModules,
  rehydration,
} from "@ef-harness/portability";

export type PortabilityDispatch =
  | { readonly handled: false }
  | { readonly handled: true; readonly result: unknown };

const LIMITS = { pool2WarmSlots: 2, heavyLanePermits: 1, sessionProcessCap: 4 };

export function handlePortabilityMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: { readonly profileDir: string },
): PortabilityDispatch {
  if (method === "portability.modules") {
    return {
      handled: true,
      result: {
        modules: [...portabilityModules],
        seams: portabilityDependencySeams(),
        ports: [
          HiddenCheckPoolStore.name,
          bundledMinGitPath.name,
          PressureHysteresisStateMachine.name,
          ThreePoolCapacityScheduler.name,
          WindowsDpapiSecretsVault.name,
          reentry.ColdOpenReconciler.name,
          AllowancePacingController.name,
          effects.ExternalEffectLedger.name,
          effects.LeaseEpochFencingGuard.name,
        ],
        vault: process.platform === "win32" ? "win32" : "unavailable",
      },
    };
  }
  if (method === "portability.orangeSlots") {
    return { handled: true, result: orangeSlots(ctx.profileDir) };
  }
  if (method === "portability.grant") {
    return { handled: true, result: durableGrant(ctx.profileDir, params) };
  }
  if (method === "portability.rehydrate") {
    return { handled: true, result: rehydrateProbe() };
  }
  return { handled: false };
}

function orangeSlots(profileDir: string): unknown {
  const global = GlobalBrokerDb.open({ root: profileDir });
  try {
    const store = new broker.SqliteGlobalGrantStore(global);
    const ports = new broker.GlobalPortLeaseAdapter(global);
    const coordinator = new broker.MachineWideSlotCoordinator(LIMITS, ports);
    coordinator.setGovernorOrange(true);
    const orange = coordinator.snapshot().pool2WarmSlots;
    coordinator.setGovernorOrange(false);
    const restored = coordinator.snapshot().pool2WarmSlots;
    return { orange, restored, store: store.databasePath.length > 0 };
  } finally {
    global.close();
  }
}

function durableGrant(profileDir: string, params: Record<string, unknown>): unknown {
  const projectId = readText(params.projectId) ?? "proj-cafe";
  const connectionId = readText(params.connectionId) ?? "openrouter-key-1";
  const grantId = readText(params.grantId) ?? "grant-cafe";
  const root = path.join(profileDir, "broker");
  fs.mkdirSync(root, { recursive: true });
  const first = GlobalBrokerDb.open({ root });
  try {
    const store = new broker.SqliteGlobalGrantStore(first);
    store.seedPool(connectionId, "micro_usd", 2_500_000);
    store.insertGrant({
      grantId,
      projectId,
      connectionId,
      currency: "micro_usd",
      grantedAmount: 2_000_000,
      consumedAmount: 0,
      issuedAtMs: 1_000,
      expiresAtMs: 1_000 + broker.GRANT_TTL_MS,
      state: "issued",
    });
  } finally {
    first.close();
  }
  const second = GlobalBrokerDb.open({ root });
  try {
    const store = new broker.SqliteGlobalGrantStore(second);
    const row = store.getGrant(grantId);
    const ports = new broker.GlobalPortLeaseAdapter(second);
    const coordinator = new broker.MachineWideSlotCoordinator(LIMITS, ports);
    coordinator.leasePort(41_010, projectId, "preview", 1_000, null);
    const listed = coordinator.snapshot().portLeases;
    return {
      ok: row?.grantedAmount === 2_000_000 && row.projectId === projectId,
      remaining: store.getPoolRemaining(connectionId, "micro_usd"),
      ports: listed,
    };
  } finally {
    second.close();
  }
}

function rehydrateProbe(): unknown {
  const database = rehydration.rebuildStateDatabase({
    projectId: "proj-cafe",
    writerEpoch: 4,
    deviceId: "device-a",
    canonicalGraphSha256: "abc",
    entities: [
      {
        id: "F-12",
        kind: "feature",
        revision: 2,
        title: "Print dialog",
        text: "Print kitchen tickets",
        fields: { priority: "high" },
      },
      {
        id: "T-03",
        kind: "task",
        revision: 1,
        title: "Wire printer",
        text: "Connect ESC/POS",
        fields: { feature: "F-12" },
      },
    ],
    history: [],
    checks: [{ id: "CHK-07", featureId: "F-12", requirementId: "REQ-1" }],
  });
  try {
    const node = database.node("F-12");
    const check = database.node("CHK-07");
    const hits = database.search("print");
    const hash = node?.contentHash ?? "";
    return {
      path: database.path,
      onDisk: fs.existsSync(database.path),
      writerEpoch: database.writerEpoch(),
      title: node?.title ?? "",
      hashOk: /^sha256:[0-9a-f]{64}$/.test(hash),
      found: hits.some((hit) => hit.id === "F-12"),
      rollup: database.taskRollup("F-12"),
      check: check?.kind ?? "",
      memory: database.path === ":memory:",
    };
  } finally {
    database.close();
    fs.rmSync(path.dirname(database.path), { recursive: true, force: true });
  }
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function portabilityTempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ef-daemon-portability-"));
}

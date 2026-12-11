// covers: AREA-CONTRACTS — packets: checkpoint, example packets, gateway roles, JSON schema, RPC shapes
import { describe, expect, it } from "vitest";
import { AttemptCheckpointSchema, AttemptCheckpointV0Schema, CandidateV1Schema, CcrV1Schema, CheckOutcomeSchema, CheckpointUpcasterRegistry, EventV1Schema, EvidenceLocatorSchema, JSON_IPC_MAX_BYTES, MergeInstructionsV1Schema, PACKET_SCHEMAS, TaskPacketV1Schema, VerificationReceiptSchema, WorkerEventSchema, checkpointV0ToV1, exportPacketJsonSchemas, formatZodError, normalizeEvidenceLocator, readCheckpoint } from "../../src/packets/index.js";
import { DaemonNotificationSchema, FrameHeaderSchema, GATEWAY_ROLES, GatewayRoleModelsSchema, JSON_RPC_CHANNEL, JsonRpcRequestSchema, JsonRpcResponseSchema, JsonRpcSuccessResponseSchema, LocatorSchema, MUTATING_RPC_METHODS, ModelRoutingSnapshotSectionSchema, READ_ONLY_RPC_METHODS, RPC_METHODS, RpcRequestSchema, RpcResponseSchema, SnapshotGetResultSchema, StreamCancelNotificationSchema, StreamControlNotificationSchema, StreamCreditGrantSchema, StreamCreditNotificationSchema, StreamEndNotificationSchema, StreamErrorNotificationSchema, TelemetryNotificationSchema, decodeFrameHeader } from "../../src/index.js";

describe("checkpoint", () => {
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
  }
  return value;
}

const v0 = {
  format_version: 0 as const,
  attempt: "attempt-1",
  step: 4,
  wip_ref: "refs/harness/checkpoints/attempt-1/4",
  session_ref: "thread-9",
  contract_versions: { "kitchen-totals": 1 },
  pending_effects: [
    {
      id: "EF-1",
      kind: "migration",
      target: "state.db",
      payload_hash: "sha256:abc",
      idempotency_key: "mig-1",
      state: "intended" as const,
    },
  ],
  handoff_artifact: null,
  updated_at: 1_763_280_000_000,
};

describe("checkpoint upcasters", () => {
  it("upgrades a frozen v0 checkpoint to v1 without mutating the source", () => {
    const source = deepFreeze(structuredClone(v0));
    const before = structuredClone(source);
    const read = readCheckpoint(source);
    expect(read.format_version).toBe(1);
    expect(read.prompt_versions).toEqual({});
    expect(read.skill_digests).toEqual({});
    expect(read.contract_versions).toEqual({ "kitchen-totals": 1 });
    expect(read.pending_effects).toEqual(v0.pending_effects);
    expect(read.wip_ref).toBe(v0.wip_ref);
    expect(source).toEqual(before);
    expect(read).not.toBe(source);
    expect(AttemptCheckpointV0Schema.parse(source).format_version).toBe(0);
  });

  it("reads a v1 checkpoint by cloning it", () => {
    const source = deepFreeze({
      ...readCheckpoint(v0),
      prompt_versions: { "leaf-worker@1": "1" },
      skill_digests: { "accessible-ui": "sha256:abc" },
    });
    const before = structuredClone(source);
    const read = readCheckpoint(source);
    expect(read).toEqual(source);
    expect(read).not.toBe(source);
    expect(source).toEqual(before);
    expect(AttemptCheckpointSchema.parse(read).format_version).toBe(1);
  });

  it("chains a registered v1 to v2 upcaster without rewriting the stored v0 object", () => {
    const registry = new CheckpointUpcasterRegistry();
    registry.register(checkpointV0ToV1);
    registry.register({
      fromVersion: 1,
      toVersion: 2,
      upcast(source) {
        const current = AttemptCheckpointSchema.parse(source);
        return { ...current, format_version: 2, resume_count: 0 };
      },
    });
    const source = deepFreeze(structuredClone(v0));
    const before = structuredClone(source);
    const upgraded = registry.upcast(source, 2) as { format_version: number; resume_count: number };
    expect(upgraded.format_version).toBe(2);
    expect(upgraded.resume_count).toBe(0);
    expect(source).toEqual(before);
    expect(upgraded).not.toBe(source);
  });
});

describe("receipts and worker events", () => {
  it("accepts a sandboxed receipt and rejects an unsandboxed receipt that still names a tier", () => {
    const receipt = {
      schema: "verification-receipt@1",
      id: "VR-7781",
      task: "T07",
      attempt: "attempt-1",
      artifact_digest: "sha256:abc",
      checks: [
        {
          check_id: "AC-31",
          check_version: 2,
          artifact_digest: "sha256:abc",
          status: "pass",
          collected_count: 4,
        },
        {
          check_id: "UI-12",
          check_version: 1,
          artifact_digest: "sha256:abc",
          status: "skip",
          collected_count: 0,
        },
      ],
      counts: { pass: 1, fail: 0, skip: 1, missing: 0, error: 0 },
      sandbox: { tier: "A", unsandboxed: false },
      static_audit: {
        schema: "static-audit@1",
        artifact_digest: "sha256:abc",
        coverage_mode: "full",
        hard: [],
        soft: [
          {
            rule_id: "special_casing",
            file: "src/app/kitchen/page.tsx",
            line: 12,
            message: "Several branches compare literal sample values.",
          },
        ],
        sandbox: { tier: "A", unsandboxed: false },
      },
    };
    expect(VerificationReceiptSchema.parse(receipt).id).toBe("VR-7781");
    expect(
      VerificationReceiptSchema.safeParse({
        ...receipt,
        sandbox: { tier: "C", unsandboxed: true },
        static_audit: undefined,
      }).success,
    ).toBe(false);
    expect(
      VerificationReceiptSchema.safeParse({
        ...receipt,
        static_audit: undefined,
        sandbox: { tier: null, unsandboxed: true },
        counts: { pass: 2, fail: 0, skip: 0, missing: 0, error: 0 },
      }).success,
    ).toBe(false);
    expect(CheckOutcomeSchema.safeParse({ status: "pass", collected_count: 0 }).success).toBe(false);
    expect(
      CheckOutcomeSchema.safeParse({
        check_id: "AC-31",
        check_version: 2,
        artifact_digest: "sha256:abc",
        status: "pass",
        collected_count: 0,
      }).success,
    ).toBe(false);
    expect(
      VerificationReceiptSchema.safeParse({
        ...receipt,
        checks: [
          {
            check_id: "AC-31",
            check_version: 2,
            artifact_digest: "sha256:abc",
            status: "pass",
            collected_count: 0,
          },
        ],
        counts: { pass: 1, fail: 0, skip: 0, missing: 0, error: 0 },
        static_audit: undefined,
      }).success,
    ).toBe(false);
  });

  it("accepts a normalized worker event and rejects a fractional usage cost", () => {
    expect(
      WorkerEventSchema.parse({
        schema: "worker-event@1",
        type: "usage",
        tokens: 12000,
        cost_micro_usd: 40_000,
      }),
    ).toMatchObject({ type: "usage", tokens: 12000 });
    expect(
      WorkerEventSchema.safeParse({
        schema: "worker-event@1",
        type: "usage",
        tokens: 12.5,
      }).success,
    ).toBe(false);
    expect(
      WorkerEventSchema.parse({
        schema: "worker-event@1",
        type: "tool.requested",
        kind: "shell",
        args: { cmd: "pnpm test" },
      }).type,
    ).toBe("tool.requested");
  });
});
});

describe("examples", () => {
const taskPacket = {
  schema: "task-packet@1",
  task: "T07",
  attempt: 2,
  epoch: 5,
  brief_version: 3,
  base: { branch: "harness/f/F12", commit: "4c1e…" },
  goal: "Print the kitchen ticket.",
  write_scope: ["src/app/kitchen/**", "tests/kitchen/print.*"],
  must: [
    { id: "SI-212", v: 2, text: "Orders after 10:45 move to the next day." },
    { id: "X-03", v: 1, text: "Show the cutoff in the kitchen." },
  ],
  contracts: [{ id: "kitchen-totals", v: 1, role: "consume" }],
  checks_visible: ["AC-31", "UI-12"],
  checks_hidden_count: 1,
  should: [{ id: "SI-220", v: 1, text: "Keep the ticket to one page." }],
  skills: [{ id: "accessible-ui", digest: "sha256:…" }],
  tools: ["edit", "harness.run", "kb.*", "harness.ask_owner", "harness.flag_blocked"],
  budget: { usd: 400_000, allowance: { "chatgpt-personal": 600_000 }, local_slots: 1 },
  limits: { wall_min: 30, max_steps: 40 },
};

const candidate = {
  schema: "candidate@1",
  task: "T07",
  attempt: 2,
  epoch: 5,
  commit: "9ab2…",
  changed_paths: ["src/app/kitchen/page.tsx"],
  dependency_intents: [],
  wiring_needs: [{ kind: "route", path: "/kitchen", component: "KitchenPage" }],
  local_checks: [{ cmd: "pnpm test tests/kitchen", exit: 0 }],
  note: "Ticket layout matches the brief.",
};

const mergeInstructions = {
  schema: "merge-instructions@1",
  task: "T07",
  commit: "9ab2…",
  diffstat: { files: 6, insertions: 214, deletions: 9 },
  exports_changed: [{ symbol: "KitchenPage", kind: "added" }],
  dependency_intents: [],
  migration_intents: [],
  wiring_needs: [{ kind: "route", path: "/kitchen", component: "KitchenPage" }],
  contracts_verified: [{ id: "kitchen-list/ui", v: 1 }],
  receipt: "VR-7781",
};

const ccr = {
  schema: "ccr@1",
  id: "CCR-14",
  from_feature: "F14",
  target: "entity:orders",
  change: { add_column: { name: "pickup_slot", type: "text", nullable: true } },
  reason: "SI-401 needs the pickup slot",
  class: "additive",
  status: "open",
};

const event = {
  schema: "event@1",
  id: "EV-55120",
  seq: 55120,
  type: "FeatureCompleted",
  revision: 214,
  subject: "F12",
  consumers: ["scheduler", "ui", "export"],
  payload: { feature: "F12" },
  created: "2026-11-16T13:05:00Z",
};

describe("core packet examples", () => {
  it("accepts the task-packet@1 example with integer micro-USD, ppm, and slots", () => {
    expect(TaskPacketV1Schema.parse(taskPacket)).toMatchObject({
      schema: "task-packet@1",
      task: "T07",
      budget: { usd: 400_000, local_slots: 1 },
      limits: { wall_min: 30, max_steps: 40 },
    });
  });

  it("accepts the candidate@1 example copied from the build pipeline", () => {
    const verbatim = {
      schema: "candidate@1",
      task: "T07",
      attempt: 2,
      epoch: 5,
      commit: "9ab2…",
      changed_paths: ["…"],
      dependency_intents: [],
      wiring_needs: [{ kind: "route", path: "/kitchen", component: "KitchenPage" }],
      local_checks: [{ cmd: "pnpm test tests/kitchen", exit: 0 }],
      note: "…",
    };
    const parsed = CandidateV1Schema.parse(verbatim);
    expect(parsed.note).toBe("…");
    expect(parsed.migration_intents).toEqual([]);
    expect(parsed.wiring_needs[0]).toEqual({
      kind: "route",
      path: "/kitchen",
      component: "KitchenPage",
    });
  });

  it("accepts the merge-instructions@1 example", () => {
    expect(MergeInstructionsV1Schema.parse(mergeInstructions).receipt).toBe("VR-7781");
  });

  it("accepts the ccr@1 example", () => {
    expect(CcrV1Schema.parse(ccr).class).toBe("additive");
  });

  it("accepts the event@1 example including seq, payload, and consumers", () => {
    expect(EventV1Schema.parse(event).consumers).toEqual(["scheduler", "ui", "export"]);
  });

  it("accepts the external-intake pdf locator example verbatim", () => {
    const verbatim = { kind: "pdf", page: 12, char_start: 1840, char_end: 1912 };
    expect(EvidenceLocatorSchema.parse(verbatim)).toEqual(verbatim);
  });

  it("accepts every camelCase locator kind", () => {
    expect(
      EvidenceLocatorSchema.parse({ kind: "turn", turnId: "turn-1", start: 0, end: 12 }),
    ).toMatchObject({ kind: "turn" });
    expect(
      EvidenceLocatorSchema.parse({
        kind: "pdf",
        page: 12,
        charStart: 1840,
        charEnd: 1912,
        bbox: [0, 0, 10, 20],
      }),
    ).toMatchObject({ kind: "pdf", charEnd: 1912 });
    expect(
      EvidenceLocatorSchema.parse({ kind: "docx", paragraph: 4, charStart: 1, charEnd: 8 }),
    ).toMatchObject({ kind: "docx" });
    expect(
      EvidenceLocatorSchema.parse({
        kind: "text",
        lineStart: 2,
        lineEnd: 4,
        charStart: 0,
        charEnd: 20,
      }),
    ).toMatchObject({ kind: "text" });
    expect(
      EvidenceLocatorSchema.parse({
        kind: "image",
        region: [1, 2, 3, 4],
        ocrText: "Orders",
      }),
    ).toMatchObject({ kind: "image" });
    expect(
      EvidenceLocatorSchema.parse({
        kind: "spec",
        jsonPointer: "/paths/~1orders/post/responses/409",
      }),
    ).toMatchObject({ kind: "spec" });
  });

  it("unifies LocatorSchema with EvidenceLocatorSchema and losslessly normalizes snake_case locators", () => {
    expect(LocatorSchema).toBe(EvidenceLocatorSchema);
    const turnSnake = EvidenceLocatorSchema.parse({ kind: "turn", turn: "T2", start: 1, end: 8 });
    expect(normalizeEvidenceLocator(turnSnake)).toEqual({
      kind: "turn",
      turnId: "T2",
      start: 1,
      end: 8,
    });
    const pdfSnake = EvidenceLocatorSchema.parse({
      kind: "pdf",
      page: 12,
      char_start: 1840,
      char_end: 1912,
    });
    expect(normalizeEvidenceLocator(pdfSnake)).toEqual({
      kind: "pdf",
      page: 12,
      charStart: 1840,
      charEnd: 1912,
    });
    const docxSnake = EvidenceLocatorSchema.parse({
      kind: "docx",
      paragraph: 4,
      char_start: 1,
      char_end: 8,
    });
    expect(normalizeEvidenceLocator(docxSnake)).toEqual({
      kind: "docx",
      paragraph: 4,
      charStart: 1,
      charEnd: 8,
    });
    const textSnake = EvidenceLocatorSchema.parse({
      kind: "text",
      line_start: 2,
      line_end: 4,
      char_start: 0,
      char_end: 20,
    });
    expect(normalizeEvidenceLocator(textSnake)).toEqual({
      kind: "text",
      lineStart: 2,
      lineEnd: 4,
      charStart: 0,
      charEnd: 20,
    });
    const imageCoords = EvidenceLocatorSchema.parse({
      kind: "image",
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      ocr_text: "Orders",
    });
    expect(normalizeEvidenceLocator(imageCoords)).toEqual({
      kind: "image",
      region: [1, 2, 30, 40],
      ocrText: "Orders",
    });
    const imageRegion = EvidenceLocatorSchema.parse({
      kind: "image",
      region: [0, 0, 120, 40],
      ocr_text: null,
    });
    expect(normalizeEvidenceLocator(imageRegion)).toEqual({
      kind: "image",
      region: [0, 0, 120, 40],
    });
    const specSnake = EvidenceLocatorSchema.parse({
      kind: "spec",
      pointer: "/paths/~1orders/post/responses/409",
    });
    expect(normalizeEvidenceLocator(specSnake)).toEqual({
      kind: "spec",
      jsonPointer: "/paths/~1orders/post/responses/409",
    });
  });
});

describe("closed packets and integer units", () => {
  it("rejects float budgets, signed zero, and NaN", () => {
    const floats = CandidateV1Schema.safeParse(candidate);
    expect(floats.success).toBe(true);
    expect(
      TaskPacketV1Schema.safeParse({
        ...taskPacket,
        budget: { usd: 0.4, allowance: { "chatgpt-personal": 0.6 }, local_slots: 1 },
      }).success,
    ).toBe(false);
    expect(
      TaskPacketV1Schema.safeParse({
        ...taskPacket,
        budget: { usd: -0, allowance: { "chatgpt-personal": 600_000 }, local_slots: 1 },
      }).success,
    ).toBe(false);
    expect(
      TaskPacketV1Schema.safeParse({
        ...taskPacket,
        budget: { usd: Number.NaN, allowance: {}, local_slots: 1 },
      }).success,
    ).toBe(false);
    const failed = TaskPacketV1Schema.safeParse({
      ...taskPacket,
      budget: { usd: 0.4, allowance: { "chatgpt-personal": 600_000 }, local_slots: 1 },
    });
    expect(failed.success).toBe(false);
    if (!failed.success) {
      const diagnostic = formatZodError(failed.error);
      expect(diagnostic.issues.length).toBeGreaterThan(0);
      expect(diagnostic.summary).toContain("budget.usd");
      expect(diagnostic.issues[0]?.path).toBe("budget.usd");
    }
  });

  it("rejects unknown keys on worker packets, wiring needs, and dependency intents", () => {
    expect(CandidateV1Schema.safeParse({ ...candidate, approved: true }).success).toBe(false);
    expect(CcrV1Schema.safeParse({ ...ccr, bypassAudit: true }).success).toBe(false);
    expect(
      CandidateV1Schema.safeParse({
        ...candidate,
        wiring_needs: [
          { kind: "route", path: "/kitchen", component: "KitchenPage", approved: true },
        ],
      }).success,
    ).toBe(false);
    expect(
      CandidateV1Schema.safeParse({
        ...candidate,
        dependency_intents: [
          { package: "zod", version: "^3.25.0", reason: "schemas", bypassAudit: true },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects an empty consumer list, an invalid class, and an inverted span", () => {
    expect(EventV1Schema.safeParse({ ...event, consumers: [] }).success).toBe(false);
    expect(CcrV1Schema.safeParse({ ...ccr, class: "cosmetic" }).success).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({
        kind: "pdf",
        page: 12,
        charStart: 1912,
        charEnd: 1840,
      }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({
        kind: "pdf",
        page: 12,
        char_start: 1912,
        char_end: 1840,
      }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({
        kind: "image",
        region: [0, 0, 0, 10],
      }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({
        kind: "text",
        lineStart: 8,
        lineEnd: 2,
        charStart: 0,
        charEnd: 4,
      }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({ kind: "spec", jsonPointer: "paths/orders" }).success,
    ).toBe(false);
  });

  it("rejects a note and a packet that exceed the JSON IPC limit", () => {
    expect(
      CandidateV1Schema.safeParse({ ...candidate, note: "n".repeat(65_537) }).success,
    ).toBe(false);
    const bulkyPath = "p".repeat(4_000);
    const changed_paths = Array.from({ length: Math.ceil(JSON_IPC_MAX_BYTES / bulkyPath.length) + 8 }, () => bulkyPath);
    expect(CandidateV1Schema.safeParse({ ...candidate, changed_paths }).success).toBe(false);
  });
});
});

describe("gateway-roles", () => {
const LEGACY_FOUR = {
  discoveryPrimary: "deepseek-flash",
  discoveryStrongerReviewer: "deepseek-v4-pro",
  planner: "deepseek-flash",
  worker: "deepseek-flash",
} as const;

describe("gateway role list and role-model schema", () => {
  it("exports the eight roles the product assigns a model to, once", () => {
    expect(GATEWAY_ROLES).toEqual([
      "discoveryPrimary",
      "discoveryStrongerReviewer",
      "planner",
      "worker",
      "architect",
      "featurePlanner",
      "taskAuthor",
      "narrativeWriter",
    ]);
    expect(new Set(GATEWAY_ROLES).size).toBe(GATEWAY_ROLES.length);
  });

  it("accepts a payload that names every role", () => {
    const all = Object.fromEntries(GATEWAY_ROLES.map((role) => [role, `model-${role}`]));
    const parsed = GatewayRoleModelsSchema.safeParse(all);
    expect(parsed.success).toBe(true);
  });

  it("still loads a payload saved by an older app version that knows only the four original roles", () => {
    const parsed = GatewayRoleModelsSchema.safeParse(LEGACY_FOUR);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.architect).toBeUndefined();
  });

  it("refuses an unknown role key, so a typo does not pass silently", () => {
    const parsed = GatewayRoleModelsSchema.safeParse({ ...LEGACY_FOUR, plannr: "deepseek-flash" });
    expect(parsed.success).toBe(false);
    expect(parsed.success || parsed.error.issues.map((issue) => issue.code)).toContain("unrecognized_keys");
  });

  it("refuses a role whose model is not text", () => {
    const parsed = GatewayRoleModelsSchema.safeParse({ ...LEGACY_FOUR, architect: 42 });
    expect(parsed.success).toBe(false);
  });

  it("accepts the full models snapshot section with all eight roles", () => {
    const roles = Object.fromEntries(GATEWAY_ROLES.map((role) => [role, `model-${role}`]));
    const section = ModelRoutingSnapshotSectionSchema.safeParse({
      activeProvider: "deepseek",
      configured: true,
      roles,
      spentMicroUsd: 0,
      reservedMicroUsd: 0,
      capMicroUsd: 10_000_000,
    });
    expect(section.success).toBe(true);
  });
});
});

describe("json-schema", () => {
describe("packet JSON Schema export", () => {
  it("exports every registered schema without unsupported-construct errors", () => {
    const exported = exportPacketJsonSchemas();
    expect(Object.keys(exported).sort()).toEqual(Object.keys(PACKET_SCHEMAS).sort());
    for (const [name, schema] of Object.entries(exported)) {
      expect(schema, name).toBeTypeOf("object");
      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    }
    expect(exported["candidate@1"]).toMatchObject({ additionalProperties: false });
    expect(exported["ccr@1"]).toMatchObject({ additionalProperties: false });
    expect(exported["task-packet@1"]).toMatchObject({
      properties: {
        budget: {
          properties: {
            usd: { type: "integer" },
            local_slots: { type: "integer" },
          },
        },
      },
    });
  });
});
});

describe("rpc", () => {
const readParams = {
  "session.hello": {
    token: "session-token",
    protocol: "1.0",
    client: { name: "window", version: "0.0.1" },
  },
  "session.ping": {},
  "project.list": {},
  "node.get": { id: "N1" },
  "node.search": { query: "orders" },
  "graph.view": { view: "board", filter: { feature: "F12" } },
  "impact.preview": { change: { field: "pickup_slot" } },
  "plan.preview": {},
  "inbox.list": { status: "open" },
  "artifact.open": { id: "ART-1", range: { start: 0, end: 64 } },
  "diff.get": { task: "T07", file: "src/app/kitchen/page.tsx", hunks: [0, 2] },
  "preview.url": { project_id: "P1" },
  "settings.get": {},
  "events.subscribe": { project: "P1", topics: ["ui"], since_seq: 10 },
  "snapshot.get": { project: "P1", views: ["board"] },
} as const;

const mutatingParams = {
  "project.open": { project_id: "P1" },
  "project.close": { project_id: "P1" },
  "chat.send": { target: "Q1", text: "Use 10:45.", clauses: ["cutoff"] },
  "question.answer": { question_id: "Q1", answer: "10:45" },
  "batch.accept": { batch_id: "B1" },
  "build.start": { project_id: "P1" },
  "build.pauseAll": { project_id: "P1" },
  "build.stop": { project_id: "P1" },
  "build.resume": { project_id: "P1" },
  "task.retry": { task: "T07" },
  "task.takeOver": { task: "T07" },
  "inbox.resolve": { id: "IN-1", resolution: "answered" },
  "preview.start": { project_id: "P1" },
  "settings.set": { key: "theme", value: "dark" },
  "diag.export": { from: 10, to: 20 },
} as const;

const event = EventV1Schema.parse({
  schema: "event@1",
  id: "EV-55120",
  seq: 55120,
  type: "FeatureCompleted",
  revision: 214,
  subject: "F12",
  consumers: ["scheduler", "ui", "export"],
  payload: {},
  created: "2026-11-16T13:05:00Z",
});

describe("window daemon RPC", () => {
  it("covers every documented method exactly once", () => {
    expect(new Set(RPC_METHODS).size).toBe(RPC_METHODS.length);
    expect(READ_ONLY_RPC_METHODS).toHaveLength(15);
    expect(MUTATING_RPC_METHODS).toHaveLength(15);
    expect([...READ_ONLY_RPC_METHODS, ...MUTATING_RPC_METHODS].sort()).toEqual(
      [...RPC_METHODS].sort(),
    );
  });

  it("accepts read-only methods without op_id and rejects op_id on them", () => {
    for (const method of READ_ONLY_RPC_METHODS) {
      const params = readParams[method];
      expect(
        JsonRpcRequestSchema.safeParse({ jsonrpc: "2.0", id: 1, method, params }).success,
        method,
      ).toBe(true);
      expect(
        JsonRpcRequestSchema.safeParse({
          jsonrpc: "2.0",
          id: 1,
          method,
          op_id: "op-1",
          params,
        }).success,
        method,
      ).toBe(false);
    }
  });

  it("requires a non-empty op_id on every mutating method", () => {
    for (const method of MUTATING_RPC_METHODS) {
      const params = mutatingParams[method];
      expect(
        JsonRpcRequestSchema.safeParse({ jsonrpc: "2.0", id: "req-1", method, params }).success,
        method,
      ).toBe(false);
      expect(
        JsonRpcRequestSchema.safeParse({
          jsonrpc: "2.0",
          id: "req-1",
          method,
          op_id: "",
          params,
        }).success,
        method,
      ).toBe(false);
      expect(
        JsonRpcRequestSchema.safeParse({
          jsonrpc: "2.0",
          id: "req-1",
          method,
          op_id: "   ",
          params,
        }).success,
        method,
      ).toBe(false);
      expect(
        JsonRpcRequestSchema.safeParse({
          jsonrpc: "2.0",
          id: "req-1",
          method,
          op_id: "op-1",
          params,
        }).success,
        method,
      ).toBe(true);
    }
  });

  it("validates event batches, resync, telemetry without seq, and credit grants", () => {
    expect(
      DaemonNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "events.batch",
        params: { from_seq: 10, to_seq: 10, events: [event] },
      }).method,
    ).toBe("events.batch");
    expect(
      DaemonNotificationSchema.safeParse({
        jsonrpc: "2.0",
        method: "events.batch",
        params: { from_seq: 12, to_seq: 10, events: [event] },
      }).success,
    ).toBe(false);
    expect(
      DaemonNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "resync_required",
        params: { project: "P1", reason: "stream_epoch_changed", stream_epoch: 3 },
        retry_after_ms: 0,
      }),
    ).toMatchObject({ method: "resync_required", retry_after_ms: 0 });
    const telemetry = TelemetryNotificationSchema.parse({
      jsonrpc: "2.0",
      method: "telemetry",
      params: { name: "tokens", fields: { n: 3 } },
    });
    expect(telemetry.params).not.toHaveProperty("seq");
    expect(
      StreamCreditGrantSchema.parse({
        jsonrpc: "2.0",
        method: "stream.credit",
        params: { stream_id: 7, credits: 4 },
      }).params.credits,
    ).toBe(4);
    expect(StreamCreditNotificationSchema).toBe(StreamCreditGrantSchema);
    expect(
      StreamControlNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "stream.cancel",
        params: { stream_id: 7, reason: "closed" },
      }).method,
    ).toBe("stream.cancel");
    expect(
      StreamCancelNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "stream.cancel",
        params: { stream_id: 7 },
      }).params.stream_id,
    ).toBe(7);
    expect(
      StreamEndNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "stream.end",
        params: { stream_id: 7, bytes_sent: 1024, sha256: "a".repeat(64) },
      }).params.bytes_sent,
    ).toBe(1024);
    expect(
      StreamErrorNotificationSchema.parse({
        jsonrpc: "2.0",
        method: "stream.error",
        params: { stream_id: 7, code: "CAS_BLOB_MISSING", message: "missing blob" },
      }).params.code,
    ).toBe("CAS_BLOB_MISSING");
  });

  it("supports project scoping, stream_epoch, snapshot pagination, and response aliases", () => {
    expect(RpcRequestSchema).toBe(JsonRpcRequestSchema);
    expect(RpcResponseSchema).toBe(JsonRpcResponseSchema);
    expect(
      JsonRpcRequestSchema.parse({
        jsonrpc: "2.0",
        id: 2,
        method: "events.subscribe",
        params: { project: "P1", topics: ["ui"], since_seq: 10, stream_epoch: 3 },
      }).method,
    ).toBe("events.subscribe");
    expect(
      JsonRpcRequestSchema.parse({
        jsonrpc: "2.0",
        id: 3,
        method: "snapshot.get",
        params: { project: "P1", views: ["board"], cursor: "cur-1" },
      }).method,
    ).toBe("snapshot.get");
    expect(
      JsonRpcRequestSchema.parse({
        jsonrpc: "2.0",
        id: 4,
        method: "artifact.open",
        params: { project: "P1", id: "ART-1" },
      }).method,
    ).toBe("artifact.open");
    expect(
      JsonRpcRequestSchema.parse({
        jsonrpc: "2.0",
        id: 5,
        method: "chat.send",
        op_id: "op-chat",
        params: { project: "P1", target: null, text: "Hello", clauses: [] },
      }).method,
    ).toBe("chat.send");
    expect(
      SnapshotGetResultSchema.parse({
        as_of_seq: 42,
        stream_epoch: 2,
        sections: { board: { cards: [] } },
        nextCursor: null,
      }).stream_epoch,
    ).toBe(2);
    expect(
      SnapshotGetResultSchema.parse({
        as_of_seq: 42,
        views: [{ name: "board", section: { cards: [] } }],
      }).as_of_seq,
    ).toBe(42);
    expect(
      JsonRpcResponseSchema.parse({
        jsonrpc: "2.0",
        id: 9,
        error: { code: -32601, message: "Method not found" },
      }),
    ).toMatchObject({ id: 9, error: { code: -32601 } });
  });

  it("keeps unknown response fields from a newer minor protocol", () => {
    expect(
      JsonRpcSuccessResponseSchema.parse({
        jsonrpc: "2.0",
        id: 4,
        result: { stream_id: 7 },
        trace_id: "t-1",
      }),
    ).toMatchObject({ result: { stream_id: 7 }, trace_id: "t-1" });
  });

  it("decodes JSON-RPC and binary frame headers", () => {
    const jsonFrame = new Uint8Array(5);
    new DataView(jsonFrame.buffer).setUint32(0, 32, false);
    jsonFrame[4] = JSON_RPC_CHANNEL;
    expect(decodeFrameHeader(jsonFrame)).toEqual({ channel: 0, length: 32 });

    const binary = new Uint8Array(9);
    const view = new DataView(binary.buffer);
    view.setUint32(0, 65_536, false);
    binary[4] = 1;
    view.setUint32(5, 7, false);
    expect(decodeFrameHeader(binary)).toEqual({ channel: 1, length: 65_536, stream_id: 7 });
    expect(FrameHeaderSchema.safeParse({ channel: 0, length: JSON_IPC_MAX_BYTES + 1 }).success).toBe(false);
    expect(() => decodeFrameHeader(new Uint8Array([0, 0, 0, 1]))).toThrow(/shorter than 5 bytes/);
  });
});
});

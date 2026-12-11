// covers: leaf groups are expanded before a model sees them, and task text stays a brief
import { describe, expect, it } from "vitest";
import { clearRequirementGroups } from "../../src/feature-plan/requirement-groups.js";
import type { RequirementGroupMember } from "../../src/feature-plan/requirement-groups.js";
import {
  authorTasks,
  buildTaskContextPacket,
  deterministicTaskDetail,
  taskPart,
  validateTaskDetail,
  validationContextFor,
  type AuthorTask,
  type AuthorWorld,
  type TaskAuthorNode,
  type TaskAuthorPort,
} from "../../src/task-author/index.js";
import type { TaskDetail } from "../../src/task-author/schema.js";
import { planAuthorWorld } from "../../src/views-export/gold-plans/index.js";

const MEMBERS: readonly RequirementGroupMember[] = [
  {
    id: "REQ-profile-budget",
    text: "When the shopper sets a budget, the profile stores the limit.",
    entityId: "entity:profile",
    touches: ["form_input"],
    files: ["src/features/profile/budget.ts"],
    title: "Budget",
  },
  {
    id: "REQ-profile-images",
    text: "When the shopper uploads a photo, the profile shows it.",
    entityId: "entity:image",
    touches: ["interactive_ui"],
    files: ["src/features/profile/images.ts"],
    title: "Images",
  },
];

function task(requirementIds: readonly string[], goal = "Store the shopper budget and photo"): AuthorTask {
  const files = ["src/features/profile/budget.ts"];
  return {
    id: "profile-leaf",
    title: "Profile budget",
    featureId: "F-Profile",
    level: "Mid",
    type: "leaf",
    goal,
    writeScope: files,
    files,
    dependsOn: [],
    checks: [
      {
        id: "chk-budget",
        kind: "unit",
        entryPoint: "src/features/profile/budget.test.ts",
        input: "limit 40",
        expected: "{ ok: true }",
        assertion: "expect(result.ok).toBe(true)",
      },
    ],
    behaviors: ["stores the budget"],
    contractIds: [],
    entityIds: ["entity:profile"],
    requirementIds,
    touches: ["form_input"],
    exports: ["setBudget"],
    seedSteps: [],
    expectedOutputs: [],
  };
}

function world(requirementIds: readonly string[], members: readonly RequirementGroupMember[] = MEMBERS): AuthorWorld {
  return {
    tasks: [task(requirementIds)],
    contracts: [],
    entities: [],
    rules: [],
    adrs: [],
    decisions: [],
    flows: [],
    conventions: [],
    errorEnvelope: "code, message, details",
    stack: [],
    featureRootOf: () => "src/features/profile",
    requirementMembers: members,
    memberIdsByGroupId: new Map([["LEAFGROUP-007", members.map((member) => member.id)]]),
  };
}

function portReturning(detail: TaskDetail, asks: string[]): TaskAuthorPort {
  const node: TaskAuthorNode = {
    fork: () => node,
    prime: () => undefined,
    ask: (instruction) => {
      asks.push(instruction);
      return Promise.resolve({ ...detail });
    },
    repair: () => Promise.resolve(null),
  };
  return { open: () => node };
}

describe("leaf group packets", () => {
  it("shows 1 to 5 member requirements and no internal group id", () => {
    const packet = buildTaskContextPacket(world(["LEAFGROUP-007"]), "profile-leaf");
    const must = packet.task.must ?? [];
    expect(must.length).toBeGreaterThanOrEqual(1);
    expect(must.length).toBeLessThanOrEqual(5);
    expect(must.map((item) => item.id)).toEqual(["REQ-profile-budget", "REQ-profile-images"]);
    expect(JSON.stringify(packet)).not.toContain("LEAFGROUP");
    expect(taskPart(packet, true)).not.toContain("LEAFGROUP");
    expect(packet.task.must).toMatchInlineSnapshot(`
      [
        {
          "id": "REQ-profile-budget",
          "text": "When the shopper sets a budget, the profile stores the limit.",
        },
        {
          "id": "REQ-profile-images",
          "text": "When the shopper uploads a photo, the profile shows it.",
        },
      ]
    `);
  });

  it("keeps at most five members and names the rest in one line", () => {
    const extra: RequirementGroupMember[] = Array.from({ length: 6 }, (_, index) => ({
      id: `REQ-extra-${String(index)}`,
      text: `Requirement ${String(index)} stores a distinct profile fact.`,
    }));
    const packet = buildTaskContextPacket(world(["LEAFGROUP-007"], extra), "profile-leaf");
    expect(packet.task.must).toHaveLength(5);
    expect(packet.task.other_requirements).toBe("Other requirements of this feature are owned by other tasks.");
    expect(JSON.stringify(packet)).not.toContain("LEAFGROUP");
  });

  it("accepts a model reply that echoes the member ids", async () => {
    const built = world(["LEAFGROUP-007"]);
    const packet = buildTaskContextPacket(built, "profile-leaf");
    const detail = deterministicTaskDetail(packet);
    const echoed: TaskDetail = {
      ...detail,
      acceptance: `${detail.acceptance} Covers REQ-profile-budget and REQ-profile-images.`,
    };
    expect(validateTaskDetail(echoed, validationContextFor(built, "profile-leaf"))).toEqual([]);
    const asks: string[] = [];
    const authored = await authorTasks({ world: built, port: portReturning(echoed, asks) });
    const result = authored.get("profile-leaf");
    expect(result?.basis).toBe("model");
    expect(asks[0]).toContain("REQ-profile-budget");
    expect(asks[0]).not.toContain("LEAFGROUP");
    expect(built.tasks[0]?.requirementIds).toEqual(["LEAFGROUP-007"]);
  });

  it("expands an explicit group map without minting groups in this process", () => {
    clearRequirementGroups();
    const members = MEMBERS.map((member) => ({ id: member.id, text: member.text, entityId: member.entityId, touches: [...(member.touches ?? [])], files: [...(member.files ?? [])], title: member.title }));
    const files = ["src/features/profile/budget.ts"];
    const leaf = {
      id: "profile-leaf",
      goal: "Store the shopper budget and photo",
      files,
      writeScope: files,
      requirementIds: ["LEAFGROUP-007"],
      touches: ["form_input"],
      entityIds: ["entity:profile"],
      exports: ["setBudget"],
      taskType: "leaf",
      checks: [],
      dependsOn: [],
      level: "Mid",
    };
    const world = planAuthorWorld({
      nodes: [],
      draft: {},
      tasks: [],
      featurePlans: [{
        featureId: "F-Profile",
        tasks: [leaf],
        integration: {
          id: "profile-int",
          goal: "Wire the profile feature",
          files: ["src/features/profile/index.ts"],
          writeScope: ["src/features/profile/index.ts"],
          requirementIds: [],
          touches: ["route"],
          taskType: "feature_integration",
          checks: [],
          dependsOn: ["profile-leaf"],
          level: "Senior",
        },
      }],
      requirementGroups: [{ featureId: "F-Profile", groupId: "LEAFGROUP-007", members }],
    });
    const packet = buildTaskContextPacket(world, "profile-leaf");
    const must = packet.task.must ?? [];
    expect(must.length).toBeGreaterThanOrEqual(1);
    expect(must.length).toBeLessThanOrEqual(5);
    expect(must.map((item) => item.id)).toEqual(["REQ-profile-budget", "REQ-profile-images"]);
    expect(must.map((item) => item.text)).toEqual(members.map((member) => member.text));
    expect(JSON.stringify(packet)).not.toContain("LEAFGROUP");
    expect(world.tasks.find((item) => item.id === "profile-leaf")?.requirementIds).toEqual(["LEAFGROUP-007"]);
  });

  it("reads the same map off a saved feature plan when the process never minted groups", () => {
    clearRequirementGroups();
    const members = MEMBERS.map((member) => ({ id: member.id, text: member.text }));
    const files = ["src/features/profile/budget.ts"];
    const world = planAuthorWorld({
      nodes: [],
      draft: {},
      tasks: [],
      featurePlans: [{
        featureId: "F-Profile",
        requirementGroups: [{ featureId: "F-Profile", groupId: "LEAFGROUP-007", members }],
        tasks: [{
          id: "profile-leaf",
          goal: "Store the shopper budget and photo",
          files,
          writeScope: files,
          requirementIds: ["LEAFGROUP-007"],
          touches: ["form_input"],
          entityIds: ["entity:profile"],
          exports: ["setBudget"],
          taskType: "leaf",
          checks: [],
          dependsOn: [],
          level: "Mid",
        }],
        integration: {
          id: "profile-int",
          goal: "Wire the profile feature",
          files: ["src/features/profile/index.ts"],
          writeScope: ["src/features/profile/index.ts"],
          requirementIds: [],
          touches: ["route"],
          taskType: "feature_integration",
          checks: [],
          dependsOn: ["profile-leaf"],
          level: "Senior",
        },
      }],
    });
    const packet = buildTaskContextPacket(world, "profile-leaf");
    expect(packet.task.must?.map((item) => item.id)).toEqual(["REQ-profile-budget", "REQ-profile-images"]);
    expect(JSON.stringify(packet)).not.toContain("LEAFGROUP");
  });

  it("stops before any model call when the signal is already aborted", async () => {
    let asks = 0;
    const node: TaskAuthorNode = {
      fork: () => node,
      prime: () => undefined,
      ask: () => {
        asks += 1;
        return Promise.resolve(null);
      },
      repair: () => Promise.resolve(null),
    };
    await expect(authorTasks({ world: world(["LEAFGROUP-007"]), port: { open: () => node }, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(asks).toBe(0);
  });
});

describe("task quality guards", () => {
  function detail(): { detail: TaskDetail; world: AuthorWorld } {
    const built = world(["REQ-profile-budget"], MEMBERS.slice(0, 1));
    const packet = buildTaskContextPacket(built, "profile-leaf");
    return { detail: deterministicTaskDetail(packet), world: built };
  }

  it("rejects a fenced implementation longer than five lines and allows a type shape", () => {
    const { detail: base, world: built } = detail();
    const context = validationContextFor(built, "profile-leaf");
    const implementation = [
      "function create(db) {",
      "  const count = db.count();",
      "  if (count > 1) return;",
      "  const row = db.insert();",
      "  db.commit();",
      "  return row;",
      "}",
    ].join("\n");
    const coded: TaskDetail = {
      ...base,
      scope_steps: [{ ...base.scope_steps[0]!, detail: "```ts\n" + implementation + "\n```" }, ...base.scope_steps.slice(1)],
    };
    expect(validateTaskDetail(coded, context).some((problem) => problem.startsWith("code_body:"))).toBe(true);

    const shape = ["type Note = {", "  id: string;", "  title: string;", "  body: string;", "  owner: string;", "  created: number;", "};"].join("\n");
    const peeked: TaskDetail = {
      ...base,
      scope_steps: [{ ...base.scope_steps[0]!, detail: "```ts\n" + shape + "\n```" }, ...base.scope_steps.slice(1)],
    };
    expect(validateTaskDetail(peeked, context).some((problem) => problem.startsWith("code_body:"))).toBe(false);
  });

  it("rejects a decision quoted from outside this project", () => {
    const { detail: base, world: built } = detail();
    const context = validationContextFor(built, "profile-leaf");
    const foreign: TaskDetail = { ...base, acceptance: `${base.acceptance} See D-foreign-migration.` };
    expect(validateTaskDetail(foreign, context).some((problem) => problem.includes("D-foreign-migration"))).toBe(true);
  });
});

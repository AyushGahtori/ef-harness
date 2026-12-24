// covers: AREA-PLAN — a local app without login or personal data gets no sign-in or privacy rules; one with them keeps them
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { releaseSpecExpansionZ3 } from "@ef-harness/spec-expansion";
import { afterEach, describe, expect, it } from "vitest";
import { buildArchitectureRequirements } from "../../src/pipeline/pipeline-planning-inputs.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(async () => {
  await releaseSpecExpansionZ3();
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const temp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

/** A careless model outline: a visitor, a session route and personal data, whatever the answers said. */
const OUTLINE = {
  project_title: "To-Do List",
  profile: "web_saas",
  roles: [
    { slug: "visitor", title: "Visitor", unauthenticated: true },
    { slug: "owner", title: "Owner" },
  ],
  entities: [{ slug: "task", title: "Task", personal_data: true, primary_field: "title" }],
  screens: [{ slug: "todo_list", title: "To-Do List", form_input: true }],
  states: [
    { slug: "active", title: "active" },
    { slug: "completed", title: "completed" },
    { slug: "deleted", title: "deleted", terminal: true },
  ],
  transitions: [
    { from_slug: "active", to_slug: "completed" },
    { from_slug: "completed", to_slug: "active" },
    { from_slug: "active", to_slug: "deleted" },
  ],
  integrations: [],
  endpoints: [
    { slug: "session", method: "GET", path: "/api/session", title: "Read session" },
    { slug: "list_tasks", method: "GET", path: "/api/tasks", title: "List tasks" },
    { slug: "create_task", method: "POST", path: "/api/tasks", title: "Add a task" },
    { slug: "update_task", method: "PATCH", path: "/api/tasks/:id", title: "Tick a task" },
    { slug: "delete_task", method: "DELETE", path: "/api/tasks/:id", title: "Delete a task" },
  ],
  extra_touches: ["personal_data", "interactive_ui", "form_input", "route"],
};

async function requirements(answers: Record<string, string>, said: string) {
  const runtime = new ProjectRuntimeManager({ profileDir: temp("ef-spec-profile-") });
  closers.push(() => runtime.close());
  const active = await runtime.createProject({ workspaceDir: path.join(temp("ef-spec-ws-"), "app"), title: "To-Do List", workItemId: "WI-T" });
  const repo = active.discovery.repo;
  const change = repo.allocateChangeSet({ origin: "chat", author: "discovery", summary: "answers" });
  for (const existing of repo.listDecisions()) {
    if (answers[existing.fields.criterion] !== undefined) continue;
    repo.updateDecision({ id: existing.id, title: existing.title, text: "delegated_default", fields: { ...existing.fields, status: "settled", basis: "delegated", value: "delegated_default", work_item: "WI-T" }, changeSetId: change.id, rev: change.rev, expectedVersion: existing.version });
  }
  for (const [criterion, value] of Object.entries({ "product.purpose": said, ...answers })) {
    const existing = repo.findDecisionByCriterion("WI-T", criterion);
    const fields = { criterion, criterionId: criterion, status: "settled", basis: "explicit", value, selectedOptionId: value, work_item: "WI-T" };
    if (existing) repo.updateDecision({ id: existing.id, title: criterion, text: value, fields: { ...existing.fields, ...fields }, changeSetId: change.id, rev: change.rev, expectedVersion: existing.version });
    else repo.insertDecision({ id: `decision:WI-T:${criterion}`, title: criterion, text: value, fields, changeSetId: change.id, rev: change.rev });
  }
  const modelGateway = {
    adapterForRole: () => ({ completeJson: async () => ({ parsed: OUTLINE, usage: { totalTokens: 1 } }) }),
  } as never;
  const result = await new SpecExpansionStage().run({
    stateDb: active.stateDb,
    workItemId: "WI-T",
    projectId: active.projectId,
    title: "To-Do List",
    modelGateway,
    discoveryReadiness: { canStart: { ready: true, disposition: "active", headline: "Ready", blockers: [] } } as never,
  });
  if (result.status !== "complete") throw new Error(result.reason);
  return buildArchitectureRequirements(result.expandedSpec);
}

const SHARED = {
  "workflows.primary": "Add tasks, tick them off and delete them",
  "data.entities": "Task",
  "data.ownership": "owner_soft_delete",
  "delivery.platform": "desktop_web",
  "deploy.target": "local_browser",
  "integrations.external": "none",
  "constraints.stack_preferences": "Node with sqlite on this computer",
};

const all = (list: Awaited<ReturnType<typeof requirements>>): string => list.map((r) => `${r.id} ${r.title} ${r.text}`).join("\n");

describe("what the answers rule out is not asked for", () => {
  it("a to-do list for one person, without login", async () => {
    const list = await requirements(
      { ...SHARED, "product.audience": "Just me, no login needed", "actors.roles": "single_role", "privacy.class": "no_personal_data" },
      "a simple to-do list app",
    );
    const text = all(list);
    expect(list.length, text).toBeLessThanOrEqual(40);
    for (const ruledOut of [/\b401\b/, /\b403\b/, /\b429\b/, /unauthenticated/i, /endpoint\.session/i, /ownership.transfer/i, /hard.delete/i, /\barchive[\/ ]/i, /personal data/i, /redact/i, /anonymi/i, /retention/i, /tenant/i]) {
      expect(text).not.toMatch(ruledOut);
    }
    // One requirement for each route, and a new item may be answered with 201.
    expect(list.filter((r) => /^M04 /.test(r.title))).toHaveLength(4);
    expect(text).toContain("200 or 201");
  }, 60_000);

  it("an app with accounts and personal data keeps the sign-in and privacy rules", async () => {
    const list = await requirements(
      { ...SHARED, "product.audience": "Customers who sign up with a login", "actors.roles": "owner_and_admin", "privacy.class": "basic_contact_data" },
      "a booking app where customers sign up and log in",
    );
    const text = all(list);
    expect(text).toMatch(/\b401\b/);
    expect(text).toMatch(/endpoint\.session/);
    expect(text).toMatch(/personal data/i);
    expect(text).toMatch(/ownership.transfer/i);
  }, 60_000);
});

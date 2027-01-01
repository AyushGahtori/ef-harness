// covers: EF_BACKEND_PLAN N5, N6 — a model mistake never becomes a question, and an answer is never erased
import { describe, expect, it } from "vitest";
import { DiscoverySessionManager, FileDraftStore } from "@ef-harness/discovery";
import { VIOLATION_CODES } from "@ef-harness/planner";
import { restoreErasedAnswers } from "../../src/discovery/restore-erased-answers.js";
import { StateDbKnowledgeGraph } from "../../src/project/project-runtime.js";
import {
  archQuestionText,
  buildArchReopenQuestionCard,
  resolveArchReopenTarget,
} from "../../src/pipeline/pipeline-orchestrator-reopen.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const template = installMigratedStateDbTemplate("reopen-rules");
const ANSWER = "Single shared user role with no login wall";

function project() {
  const { stateDb, projectId } = template.open();
  const discovery = new DiscoverySessionManager({
    graph: new StateDbKnowledgeGraph(stateDb.writer),
    drafts: new FileDraftStore(template.profileDir(projectId)),
  });
  discovery.startProject({ workItemId: "WI-PROJECT", title: "todo" });
  const change = discovery.repo.allocateChangeSet({ origin: "chat", author: "developer", summary: "answer" });
  discovery.repo.insertDecision({
    id: "D-actors",
    title: "Who uses the app",
    text: ANSWER,
    fields: {
      criterion: "actors.roles",
      status: "settled",
      basis: "explicit",
      value: ANSWER,
      work_item: "WI-PROJECT",
      evidence: [{ turnId: "turn-0001", start: 0, end: ANSWER.length, quote: ANSWER }],
    },
    changeSetId: change.id,
    rev: change.rev,
  });
  const runtime = { discovery, stateDb, workItemId: "WI-PROJECT", projectId } as never;
  return { discovery, stateDb, runtime };
}

function reopened(code: string, ids: string[]) {
  const item = { code, message: `internal text skeleton.ok F-Tasks REQ-1 (${code})`, ids, cycle: [] };
  return { reason: "consistency_gate_rejected", issues: [item], violations: [item] } as never;
}

const spec = { decisions: [] } as never;
const ASKING = ["unresolved_contradictions", "blocked", "brownfield_rewrite"];

describe("which errors may become a question", () => {
  it("asks only for a contradiction, a missing decision or a rewrite", () => {
    const { runtime } = project();
    const asked = VIOLATION_CODES.filter(
      // Every violation names an existing decision, as the sorted list of unplaced requirements did.
      (code) => resolveArchReopenTarget(runtime, reopened(code, ["D-actors"]), spec).kind !== "internal_failure",
    );
    expect([...asked].sort()).toEqual([...ASKING].sort());
  });

  it("asks nothing when the model does not say which decision is missing", () => {
    const { runtime } = project();
    expect(resolveArchReopenTarget(runtime, reopened("blocked", []), spec).kind).toBe("internal_failure");
  });

  it("never shows internal error text, and offers to keep the old answer first", () => {
    const { runtime } = project();
    const target = resolveArchReopenTarget(runtime, reopened("unresolved_contradictions", ["D-actors"]), spec);
    expect(target.kind).toBe("existing");
    if (target.kind === "internal_failure") return;
    const card = buildArchReopenQuestionCard(runtime, target, 1);
    expect(JSON.stringify(card)).not.toMatch(/skeleton|REQ-|F-Tasks/);
    expect(card.questions[0]?.options[0]).toMatchObject({ id: "keep_answer", label: `Keep my answer: ${ANSWER}` });
    expect(archQuestionText("blocked", "login")).toContain('"login"');
  });
});

describe("an erased answer is put back", () => {
  it("restores the answer an earlier version emptied", () => {
    const { discovery, stateDb } = project();
    const before = discovery.repo.getDecision("D-actors")!;
    const change = discovery.repo.allocateChangeSet({
      origin: "planner",
      author: "architecture",
      summary: "Reopen actors.roles from architecture",
    });
    const fields = { ...before.fields };
    delete fields.basis;
    discovery.repo.updateDecision({
      id: before.id,
      title: before.title,
      text: before.text,
      fields: { ...fields, status: "conflict", value: null },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: before.version,
    });

    expect(restoreErasedAnswers(discovery.repo, stateDb)).toEqual(["D-actors"]);
    expect(discovery.repo.getDecision("D-actors")?.fields).toMatchObject({ status: "settled", value: ANSWER, basis: "explicit" });
    expect(restoreErasedAnswers(discovery.repo, stateDb)).toEqual([]);
  });
});

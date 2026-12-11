// covers: WP11 — replay of the Swipe Shop project: an instruction turn is not the product, and a newer brief replaces an old purpose
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DiscoverySessionManager,
  FileDraftStore,
  LocalSqliteKnowledgeGraph,
  describePlanningChange,
  type DiscoveryDbRepo,
  type OpeningReview,
  type OpeningReviewer,
} from "../../src/core/index.js";

const WORK_ITEM = "WI-PROJECT";
const INSTRUCTION = "Read docs/handoff/11-tests-finish-parallel.md and execute it";
const SHOP_BRIEF = "Build a Swipe Shop app where small makers list products and customers swipe to save them.";

/** Stands in for a model that quotes the whole message as the purpose and audience, the way the bug did. */
class WholeMessageReviewer implements OpeningReviewer {
  review(text: string): OpeningReview {
    const explicitValues = ["product.purpose", "product.audience"].map((criterionId) => ({
      criterionId,
      value: text,
      quote: text,
      start: 0,
      end: text.length,
      rubricId: "opening.1" as const,
    }));
    return {
      evidence: [],
      rubricsCovered: [],
      explicitValues,
      partialCriteria: [],
      acceptanceExamples: [],
      needsConfirmation: [],
      delegation: null,
    };
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function openProject(): { session: DiscoverySessionManager; repo: DiscoveryDbRepo } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-wp11-"));
  let clock = 1_700_000_000_000;
  const session = new DiscoverySessionManager({
    graph: new LocalSqliteKnowledgeGraph(":memory:"),
    drafts: new FileDraftStore(path.join(dir, "drafts")),
    reviewer: new WholeMessageReviewer(),
    now: () => (clock += 1),
  });
  session.startProject({ workItemId: WORK_ITEM, title: "Swipe Shop" });
  cleanups.push(() => {
    session.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { session, repo: session.repo };
}

function valueOf(repo: DiscoveryDbRepo, criterionId: string): { status: string; value: unknown } {
  const decision = repo.findDecisionByCriterion(WORK_ITEM, criterionId);
  if (!decision) throw new Error(`no decision for ${criterionId}`);
  return { status: decision.fields.status, value: decision.fields.value };
}

/** Writes a settled value as an older run did: explicit basis, evidence from one turn. */
function seedSettled(repo: DiscoveryDbRepo, criterionId: string, value: string, turnId: string): void {
  repo.transaction(() => {
    const decision = repo.findDecisionByCriterion(WORK_ITEM, criterionId);
    if (!decision) throw new Error(`no decision for ${criterionId}`);
    const change = repo.allocateChangeSet({ origin: "chat", author: "developer", summary: "legacy seed" });
    repo.updateDecision({
      id: decision.id,
      title: decision.title,
      text: value,
      fields: {
        ...decision.fields,
        status: "settled",
        basis: "explicit",
        value,
        evidence: [{ turnId, start: 0, end: value.length, quote: value }],
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: decision.version,
    });
  });
}

describe("WP11: the Swipe Shop replay", () => {
  it("an instruction turn settles no purpose, audience or workflow", () => {
    const { session, repo } = openProject();
    session.send({ workItemId: WORK_ITEM, text: INSTRUCTION, target: null, opId: "op-1" });

    expect(valueOf(repo, "product.purpose").status).toBe("open");
    expect(valueOf(repo, "product.audience").status).toBe("open");
    expect(valueOf(repo, "workflows.primary").status).toBe("open");
  });

  it("the brief after the instruction makes the shop the purpose and audience", () => {
    const { session, repo } = openProject();
    session.send({ workItemId: WORK_ITEM, text: INSTRUCTION, target: null, opId: "op-1" });
    session.send({ workItemId: WORK_ITEM, text: SHOP_BRIEF, target: null, opId: "op-2" });

    expect(valueOf(repo, "product.purpose")).toEqual({ status: "settled", value: SHOP_BRIEF });
    expect(valueOf(repo, "product.audience")).toEqual({ status: "settled", value: SHOP_BRIEF });
  });

  it("a brief replaces a purpose that came from an earlier turn, retires that turn's questions, and says so once", () => {
    const { session, repo } = openProject();
    session.send({ workItemId: WORK_ITEM, text: INSTRUCTION, target: null, opId: "op-1" });
    const instructionTurn = repo.listTurns()[0]!.id;
    // An older run settled the instruction as the purpose before the gate existed.
    seedSettled(repo, "product.purpose", INSTRUCTION, instructionTurn);
    seedSettled(repo, "product.audience", INSTRUCTION, instructionTurn);
    session.reviseScope({
      workItemId: WORK_ITEM,
      reason: "Project-local out-of-the-box architecture critic questions",
      added: [
        {
          decisionId: "D-proj-test-migration",
          criterionId: "project.test_migration",
          title: "Test migration",
          neededForPlanning: true,
          sourceTurnIds: [instructionTurn],
        },
        {
          // Read from the turn that is about to be written, so it must survive the replacement.
          decisionId: "D-proj-shop-rule",
          criterionId: "project.shop_rule",
          title: "Swipe rule",
          neededForPlanning: true,
          sourceTurnIds: ["turn-0002"],
        },
      ],
    });

    const previous = String(valueOf(repo, "product.purpose").value);
    session.send({ workItemId: WORK_ITEM, text: SHOP_BRIEF, target: null, opId: "op-2" });
    const briefTurn = repo.listTurns().at(-1)!.id;
    expect(briefTurn).toBe("turn-0002");

    expect(valueOf(repo, "product.purpose")).toEqual({ status: "settled", value: SHOP_BRIEF });
    expect(valueOf(repo, "product.audience")).toEqual({ status: "settled", value: SHOP_BRIEF });
    expect(repo.getDecision("D-proj-test-migration")?.fields.status).toBe("not_applicable");
    expect(repo.getDecision("D-proj-shop-rule")?.fields.status).toBe("open");

    expect(describePlanningChange(previous, SHOP_BRIEF)).toBe(
      `Now planning: ${SHOP_BRIEF.replace(/\.$/, "")}. (Replaced: ${INSTRUCTION}.)`,
    );
  });

  it("a replaced value does not retire settled or non-proj decisions", () => {
    const { session, repo } = openProject();
    session.send({ workItemId: WORK_ITEM, text: INSTRUCTION, target: null, opId: "op-1" });
    const instructionTurn = repo.listTurns()[0]!.id;
    seedSettled(repo, "product.purpose", INSTRUCTION, instructionTurn);
    seedSettled(repo, "product.audience", INSTRUCTION, instructionTurn);
    session.reviseScope({
      workItemId: WORK_ITEM,
      reason: "Corpus question",
      added: [
        {
          decisionId: "D-corpus-deploy-target",
          criterionId: "deploy.target",
          title: "Deploy target",
          neededForPlanning: true,
          sourceTurnIds: [instructionTurn],
        },
      ],
    });

    session.send({ workItemId: WORK_ITEM, text: SHOP_BRIEF, target: null, opId: "op-2" });

    expect(repo.getDecision("D-corpus-deploy-target")?.fields.status).toBe("open");
  });
});

// covers: AREA-INTAKE — discovery controller end-to-end RPCs (release tier)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AntiNagGuard,
  DeterministicClarifyRephraser,
  DiscoveryPromptOrchestrator,
  type ModelCompletionRequest,
} from "@ef-harness/discovery";
import {
  DiscoverySnapshotSectionSchema,
  ModelRoutingSnapshotSectionSchema,
  ProjectSnapshotInfoSchema,
} from "@ef-harness/shared-contracts";
import { fakeProject, inProcessDaemon } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipeClient, tempProfile, uniquePipe } from "../bootstrap/support.js";
import {
  buildDiscoveryCompletion,
  HORSE_TINDER_PROMPT,
  type ChatSendResponse,
  type SnapshotResponse,
} from "../chat/discovery-double.js";

function unescapeXml(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractDataBlock(promptText: string, source: string): string {
  const pattern = new RegExp(`<data source="${source}">\\r?\\n([\\s\\S]*?)\\r?\\n</data>`);
  const match = pattern.exec(promptText);
  return match?.[1] ? unescapeXml(match[1]) : "";
}

function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ef-dc-${label}-`));
}

interface BatchEventRecord {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

function extractDiscoveryEvents(notifications: readonly unknown[]): BatchEventRecord[] {
  const out: BatchEventRecord[] = [];
  for (const note of notifications) {
    if (!note || typeof note !== "object") continue;
    const record = note as { method?: string; params?: { events?: BatchEventRecord[] } };
    if (record.method === "events.batch" && Array.isArray(record.params?.events)) {
      for (const event of record.params.events) {
        if (event.type.startsWith("discovery.")) out.push(event);
      }
    }
  }
  return out;
}

describe("DiscoveryController end-to-end RPCs", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  async function startTestDaemon(options: {
    profile: string;
    pipe: string;
    onPrompt?: (request: ModelCompletionRequest) => string;
  }) {
    const gateway = createModelGateway({
      providerOverride: {
        provider: "openai",
        apiKey: ["sk-", "test", "-dc-0001"].join(""),
      },
      overrideAdapters: {
        discoveryPrimary: {
          async complete(request) {
            return { text: options.onPrompt ? options.onPrompt(request) : "{}" };
          },
        },
        discoveryStrongerReviewer: {
          async complete(request) {
            return { text: options.onPrompt ? options.onPrompt(request) : "{}" };
          },
        },
      },
    });
    const kit = await inProcessDaemon({
      profileDir: options.profile,
      pipePath: options.pipe,
      daemonVersion: "0.0.0",
      sandboxTier: "C",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 0,
      diffNote: "discovery-controller test",
      largeDiffBytes: 0,
      modelGateway: gateway,
    });
    const token = readSessionToken(path.join(options.profile, "session.token"));
    const client = await PipeClient.connect(options.pipe, token);
    cleanups.push(async () => {
      client.close();
      await kit.close().catch(() => undefined);
    });
    return { kit, client };
  }

  it("supports project.create, project.open, silent batch pass-through, and persistence across daemon restart", async () => {
    const profile = tempProfile("dc-persist");
    const wsParent = makeTempDir("ws");
    const workspaceDir = path.join(wsParent, "horse-tinder");
    cleanups.push(async () => {
      fs.rmSync(wsParent, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    });

    const promptText =
      "Build Horse Tinder for horse owners to browse Buttercup and Duke in a browser, with undo. Choose the stack and local storage yourself.";

    const batchResolveCalls: string[][] = [];
    const promptHandler = (request: ModelCompletionRequest): string => {
      if (request.promptId === "opening-review@1") {
        const start = promptText.indexOf("Build Horse Tinder");
        const delegationStart = promptText.indexOf("Choose the stack");
        return JSON.stringify({
          rubrics: [
            {
              rubric: "opening.1",
              covered: ["purpose"],
              claims: [
                {
                  criterion: "product.purpose",
                  kind: "value",
                  value: "Browse and match horses",
                  evidence: [{ turn: "turn-0001", start, end: start + 18, quote: "Build Horse Tinder" }],
                },
              ],
              smallest_gap: null,
            },
            {
              rubric: "opening.5",
              covered: ["delegation"],
              claims: [
                {
                  criterion: "constraints.stack_preferences",
                  kind: "delegation",
                  value: null,
                  evidence: [
                    {
                      turn: "turn-0001",
                      start: delegationStart,
                      end: promptText.length,
                      quote: "Choose the stack and local storage yourself.",
                    },
                  ],
                },
              ],
              smallest_gap: null,
            },
          ],
          follow_up: null,
          domains: [],
        });
      }

      if (request.promptId === "batch-resolve@1") {
        const criteria = JSON.parse(extractDataBlock(request.prompt, "criteria")) as Array<{
          id: string;
          questionId: string;
        }>;
        batchResolveCalls.push(criteria.map((c) => c.id));
        const round = batchResolveCalls.length;
        // Round 1: settle ALL criteria in the first batch from user quotes so batch 1 passes silently!
        if (round === 1) {
          return JSON.stringify({
            proposals: criteria.map((criterion) => {
              const quote =
                criterion.id === "product.audience"
                  ? "horse owners"
                  : criterion.id === "workflows.primary"
                    ? "browse Buttercup and Duke"
                    : "in a browser";
              const start = promptText.indexOf(quote);
              return {
                criterion: criterion.id,
                question: criterion.questionId,
                status: "settled",
                basis: "explicit",
                value: quote,
                evidence: [{ turn: "turn-0001", start, end: start + quote.length, quote }],
                rule: null,
                premises: [],
                delegation: null,
                conflict: null,
                missing_detail: null,
              };
            }),
            proposed_gaps: [],
          });
        }
        // Round 2: leave remaining gaps open so a QuestionCard is emitted.
        return JSON.stringify({
          proposals: criteria.map((criterion) => ({
            criterion: criterion.id,
            question: criterion.questionId,
            status: "missing",
            basis: null,
            value: null,
            evidence: [],
            rule: null,
            premises: [],
            delegation: null,
            conflict: null,
            missing_detail: `Need user decision for ${criterion.id}`,
          })),
          proposed_gaps: [],
        });
      }

      if (request.promptId === "clarify@1") {
        const meta = JSON.parse(extractDataBlock(request.prompt, "question")) as {
          question_id: string;
          criterion: string;
        };
        const options = JSON.parse(extractDataBlock(request.prompt, "options")) as Array<{
          id: string;
          label: string;
          recommended?: boolean;
        }>;
        return JSON.stringify({
          question_id: meta.question_id,
          criterion: meta.criterion,
          text: `Clarified: how should ${meta.criterion} work for Horse Tinder?`,
          options: options.map((opt) => ({
            id: opt.id,
            label: opt.label,
            recommended: opt.recommended === true,
          })),
          free_text: true,
        });
      }

      return "{}";
    };

    const first = await startTestDaemon({
      profile,
      pipe: uniquePipe("dc-persist-1"),
      onPrompt: promptHandler,
    });

    const created = (await first.client.request("project.create", {
      workspaceDir,
      title: "Horse Tinder",
      workItemId: "WI-HT",
    })) as { project: { projectId: string; workItemId: string; workspaceDir: string; title: string } };

    expect(created.project.workItemId).toBe("WI-HT");
    expect(created.project.title).toBe("Horse Tinder");
    expect(fs.existsSync(path.join(workspaceDir, ".git"))).toBe(true);

    const chatRes = (await first.client.request("chat.send", {
      project: "m1",
      target: null,
      text: promptText,
      clauses: [],
    })) as { accepted: boolean; discovery: unknown };
    expect(chatRes.accepted).toBe(true);

    // Silent batch pass-through should have advanced past Batch 1 into Batch 2.
    expect(batchResolveCalls.length).toBeGreaterThanOrEqual(2);
    const snapBefore = (await first.client.request("snapshot.get", { project: "m1" })) as {
      sections: { discovery: unknown; chat: { messages: Array<{ text: string }> }; project: { workItemId: string } };
    };
    const discoveryBefore = DiscoverySnapshotSectionSchema.parse(snapBefore.sections.discovery);
    expect(discoveryBefore.currentCard).not.toBeNull();
    const cardCriterionIds = discoveryBefore.currentCard?.questions.map((q) => q.criterionId) ?? [];
    for (const settledId of batchResolveCalls[0] ?? []) {
      expect(cardCriterionIds).not.toContain(settledId);
    }

    first.client.close();
    await first.kit.close();

    // Start a fresh daemon on the same profile and open the persisted project.
    const second = await startTestDaemon({
      profile,
      pipe: uniquePipe("dc-persist-2"),
      onPrompt: promptHandler,
    });

    const opened = (await second.client.request("project.open", {
      workspaceDir,
    })) as { project: { projectId: string; workItemId: string; title: string }; discovery: unknown };
    expect(opened.project.projectId).toBe(created.project.projectId);
    expect(opened.project.workItemId).toBe("WI-HT");

    const snapAfter = (await second.client.request("snapshot.get", { project: "m1" })) as {
      sections: { discovery: unknown; chat: { messages: Array<{ text: string }> } };
    };
    const discoveryAfter = DiscoverySnapshotSectionSchema.parse(snapAfter.sections.discovery);
    expect(snapAfter.sections.chat.messages).toEqual(snapBefore.sections.chat.messages);
    expect(discoveryAfter.currentCard).toEqual(discoveryBefore.currentCard);
    expect(discoveryAfter.chosenForYou).toEqual(discoveryBefore.chosenForYou);
    expect(discoveryAfter.readiness).toEqual(discoveryBefore.readiness);
  });

  it("exercises discovery.answer, acceptRecommended, autopilot must-ask-floor stop, skipOrDefer zero credit, rephrase, and outbox events", async () => {
    const profile = tempProfile("dc-rpcs");
    const wsParent = makeTempDir("ws-rpcs");
    const workspaceDir = path.join(wsParent, "demo-app");
    cleanups.push(async () => {
      fs.rmSync(wsParent, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    });

    let clarifyCalls = 0;
    const promptHandler = (request: ModelCompletionRequest): string => {
      if (request.promptId === "opening-review@1") {
        return JSON.stringify({
          rubrics: [],
          follow_up: { rubric: "opening.1", question: "What would you like to build?" },
          domains: [],
        });
      }
      if (request.promptId === "batch-resolve@1") {
        const criteria = JSON.parse(extractDataBlock(request.prompt, "criteria")) as Array<{
          id: string;
          questionId: string;
        }>;
        return JSON.stringify({
          proposals: criteria.map((c) => ({
            criterion: c.id,
            question: c.questionId,
            status: "missing",
            basis: null,
            value: null,
            evidence: [],
            rule: null,
            premises: [],
            delegation: null,
            conflict: null,
            missing_detail: "Unanswered",
          })),
          proposed_gaps: [],
        });
      }
      if (request.promptId === "clarify@1") {
        clarifyCalls += 1;
        const meta = JSON.parse(extractDataBlock(request.prompt, "question")) as {
          question_id: string;
          criterion: string;
        };
        const options = JSON.parse(extractDataBlock(request.prompt, "options")) as Array<{
          id: string;
          label: string;
          recommended?: boolean;
        }>;
        return JSON.stringify({
          question_id: meta.question_id,
          criterion: meta.criterion,
          text: `Rephrased for ${meta.criterion}: pick the best fit.`,
          options: options.map((opt) => ({
            id: opt.id,
            label: opt.label,
            recommended: opt.recommended === true,
          })),
          free_text: true,
        });
      }
      return "{}";
    };

    const { client } = await startTestDaemon({
      profile,
      pipe: uniquePipe("dc-rpcs"),
      onPrompt: promptHandler,
    });

    await client.request("project.create", {
      workspaceDir,
      title: "Demo App",
      workItemId: "WI-DEMO",
    });

    const sub = (await client.request("events.subscribe", {
      project: "m1",
      topics: ["discovery"],
      since_seq: 0,
      stream_epoch: 1,
    })) as { status: string };
    expect(sub.status).toBe("live");

    await client.request("chat.send", {
      project: "m1",
      target: null,
      text: "Let us plan a simple app.",
      clauses: [],
    });

    const initialSnap = (await client.request("snapshot.get", { project: "m1" })) as {
      sections: { discovery: unknown };
    };
    const initialDiscovery = DiscoverySnapshotSectionSchema.parse(initialSnap.sections.discovery);
    const firstCard = initialDiscovery.currentCard;
    expect(firstCard).not.toBeNull();
    const leadQuestion = firstCard?.questions[0];
    expect(leadQuestion).toBeDefined();
    if (!leadQuestion) throw new Error("expected lead question");

    // 1. discovery.rephrase preserves questionId, invokes clarify@1, bumps optionsVersion, grants zero credit.
    const settledBeforeRephrase = initialDiscovery.readiness.known.settledTotal;
    const rephrased = (await client.request("discovery.rephrase", {
      workItemId: "WI-DEMO",
      questionId: leadQuestion.questionId,
    })) as { questionId: string; rephrased: boolean; discovery: unknown };
    const afterRephrase = DiscoverySnapshotSectionSchema.parse(rephrased.discovery);
    expect(rephrased.rephrased).toBe(true);
    expect(rephrased.questionId).toBe(leadQuestion.questionId);
    const rephrasedItem = afterRephrase.currentCard?.questions.find(
      (q) => q.questionId === leadQuestion.questionId,
    );
    expect(rephrasedItem?.questionId).toBe(leadQuestion.questionId);
    expect(rephrasedItem?.rephrased).toBe(true);
    expect(rephrasedItem?.text).toContain("Rephrased");
    expect(clarifyCalls).toBeGreaterThanOrEqual(2);
    expect(rephrasedItem?.optionsVersion).toBeGreaterThan(leadQuestion.optionsVersion);
    expect(afterRephrase.readiness.known.settledTotal).toBe(settledBeforeRephrase);

    // 2. Stale optionsVersion on discovery.answer is rejected.
    await expect(
      client.request("discovery.answer", {
        workItemId: "WI-DEMO",
        questionId: leadQuestion.questionId,
        optionsVersion: leadQuestion.optionsVersion, // stale after rephrase!
        freeText: "Old version answer",
      }),
    ).rejects.toThrow(/Stale optionsVersion/);

    // 3. Valid discovery.answer settles explicitly.
    const answered = (await client.request("discovery.answer", {
      workItemId: "WI-DEMO",
      questionId: leadQuestion.questionId,
      optionsVersion: rephrasedItem?.optionsVersion,
      selectedOptionIds: [leadQuestion.options[0]?.id ?? "manage_entries"],
    })) as { accepted: boolean; discovery: unknown };
    expect(answered.accepted).toBe(true);
    const afterAnswer = DiscoverySnapshotSectionSchema.parse(answered.discovery);
    expect(afterAnswer.readiness.known.explicitCount).toBe(1);

    // 4. discovery.autopilot delegates safe non-must-ask criteria and stops on must-ask-floor!
    const autopilotRes = (await client.request("discovery.autopilot", {
      workItemId: "WI-DEMO",
      enabled: true,
    })) as { autopilotState: { halted: boolean; haltReason: string | null; haltCriterionId: string | null }; discovery: unknown };
    expect(autopilotRes.autopilotState.halted).toBe(true);
    expect(autopilotRes.autopilotState.haltReason).toBe("must_ask");
    expect(autopilotRes.autopilotState.haltCriterionId).not.toBeNull();
    const afterAutopilot = DiscoverySnapshotSectionSchema.parse(autopilotRes.discovery);
    expect(afterAutopilot.chosenForYou.length).toBeGreaterThan(0);
    expect(afterAutopilot.chosenForYou.every((item) => item.basis === "delegated")).toBe(true);
    expect(afterAutopilot.readiness.canStart.ready).toBe(false);

    // 5. discovery.acceptRecommended holds remaining must-ask questions open instead of delegating them.
    const acceptRes = (await client.request("discovery.acceptRecommended", {
      workItemId: "WI-DEMO",
    })) as { delegatedCriterionIds: string[]; held: Array<{ criterionId: string; badge: string }>; discovery: unknown };
    expect(acceptRes.held.length).toBeGreaterThan(0);
    const afterAccept = DiscoverySnapshotSectionSchema.parse(acceptRes.discovery);
    expect(afterAccept.readiness.canStart.ready).toBe(false);

    // 6. discovery.skipOrDefer on a must-ask question refuses deferral with zero credit.
    const mustAskQuestion = afterAccept.currentCard?.questions[0];
    expect(mustAskQuestion).toBeDefined();
    if (!mustAskQuestion) throw new Error("expected remaining must-ask question");
    const settledBeforeSkip = afterAccept.readiness.known.settledTotal;
    const mustSkip = (await client.request("discovery.skipOrDefer", {
      workItemId: "WI-DEMO",
      questionId: mustAskQuestion.questionId,
      reason: "Try skipping must-ask",
    })) as { deferred: boolean; reason: string | null; discovery: unknown };
    expect(mustSkip.deferred).toBe(false);
    expect(mustSkip.reason).toContain("must-ask");
    const afterMustSkip = DiscoverySnapshotSectionSchema.parse(mustSkip.discovery);
    expect(afterMustSkip.readiness.known.settledTotal).toBe(settledBeforeSkip);

    // 7. Answer remaining must-ask questions; verify deferral on optional criterion gives zero credit.
    let guard = 0;
    let currentDiscovery = afterMustSkip;
    while (currentDiscovery.currentCard && currentDiscovery.currentCard.questions.length > 0 && guard < 10) {
      guard += 1;
      const q = currentDiscovery.currentCard.questions[0];
      if (!q) break;
      const res = (await client.request("discovery.answer", {
        workItemId: "WI-DEMO",
        questionId: q.questionId,
        optionsVersion: q.optionsVersion,
        freeText: `Explicit answer for ${q.criterionId}`,
      })) as { discovery: unknown };
      currentDiscovery = DiscoverySnapshotSectionSchema.parse(res.discovery);
    }

    expect(currentDiscovery.readiness.canStart.ready).toBe(true);
    expect(currentDiscovery.currentCard).toBeNull();

    // 8. Verify discovery.card, discovery.readiness, and discovery.chosenForYou events were published.
    const emitted = extractDiscoveryEvents(client.notifications());
    expect(emitted.some((e) => e.type === "discovery.card")).toBe(true);
    expect(emitted.some((e) => e.type === "discovery.readiness")).toBe(true);
    expect(emitted.some((e) => e.type === "discovery.chosenForYou")).toBe(true);
  });

  it("defers an optional question with zero readiness credit via discovery.skipOrDefer", async () => {
    const profile = tempProfile("dc-defer");
    const wsParent = makeTempDir("ws-defer");
    const workspaceDir = path.join(wsParent, "defer-app");
    cleanups.push(async () => {
      fs.rmSync(wsParent, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    });

    const { client } = await startTestDaemon({
      profile,
      pipe: uniquePipe("dc-defer"),
      onPrompt: (request) => {
        if (request.promptId === "opening-review@1") {
          return JSON.stringify({
            rubrics: [],
            follow_up: { rubric: "opening.1", question: "What are you building?" },
            domains: [],
          });
        }
        if (request.promptId === "batch-resolve@1") {
          const criteria = JSON.parse(extractDataBlock(request.prompt, "criteria")) as Array<{
            id: string;
            questionId: string;
          }>;
          return JSON.stringify({
            proposals: criteria.map((c) => ({
              criterion: c.id,
              question: c.questionId,
              status: "missing",
              basis: null,
              value: null,
              evidence: [],
              rule: null,
              premises: [],
              delegation: null,
              conflict: null,
              missing_detail: "Missing",
            })),
            proposed_gaps: [],
          });
        }
        return "{}";
      },
    });

    await client.request("project.create", {
      workspaceDir,
      title: "Defer App",
      workItemId: "WI-DEFER",
    });

    // Defer an optional criterion (`constraints.deadline_budget`, questionId `Q-CORE-BUDGET`).
    const beforeSnap = (await client.request("snapshot.get", { project: "m1" })) as {
      sections: { discovery: unknown };
    };
    const before = DiscoverySnapshotSectionSchema.parse(beforeSnap.sections.discovery);

    const deferRes = (await client.request("discovery.skipOrDefer", {
      workItemId: "WI-DEFER",
      questionId: "Q-CORE-BUDGET",
      reason: "Decide budget in wave 2",
      revisitWave: "wave-2",
    })) as { deferred: boolean; discovery: unknown };

    expect(deferRes.deferred).toBe(true);
    const after = DiscoverySnapshotSectionSchema.parse(deferRes.discovery);
    expect(after.readiness.known.deferredCount).toBe(before.readiness.known.deferredCount + 1);
    expect(after.readiness.known.settledTotal).toBe(before.readiness.known.settledTotal);
    expect(after.historySummary.deferredCriteria).toContain("constraints.deadline_budget");
    expect(after.historySummary.settledCriteria).not.toContain("constraints.deadline_budget");
  });

  it("wires AntiNagGuard and OrchestratorClarifyRephraser to clarify@1 with deterministic offline fallback", async () => {
    const orchestrator = new DiscoveryPromptOrchestrator({
      primary: {
        async complete(request) {
          if (request.promptId === "clarify@1") {
            return {
              text: JSON.stringify({
                question_id: "Q-TONE",
                criterion: "visual.tone",
                text: "Pick a concrete visual tone for this app.",
                options: [
                  { id: "warm", label: "Warm and friendly", recommended: true },
                  { id: "minimal", label: "Minimal monochrome", recommended: false },
                ],
                free_text: true,
              }),
            };
          }
          return { text: "{}" };
        },
      },
      strongerReviewer: {
        async complete() {
          return { text: "{}" };
        },
      },
    });

    const guardWithModel = new AntiNagGuard(new DeterministicClarifyRephraser(), orchestrator);
    const question = {
      id: "Q-TONE",
      text: "What tone should we use?",
      options: [
        { id: "warm", label: "Warm and friendly", recommended: true },
        { id: "minimal", label: "Minimal monochrome", recommended: false },
      ],
      targetCriteria: ["visual.tone"],
      requiresSettled: [],
      touches: ["interactive_ui" as const],
      catalogPriority: 1,
      complex: false,
      conflictResolution: false,
      mustAsk: false,
      bundleGroup: null,
      whyAsking: "Sets visual direction.",
      projectLocal: false,
    };
    const criterionState = {
      id: "visual.tone",
      decisionId: "D-visual-tone",
      label: "the visual tone",
      status: "open" as const,
      mustAsk: false,
      scope: "leaf" as const,
      askCount: 1,
      lastAskedTurn: 1,
      skipCount: 1,
      ambiguous: false,
      requiresSettled: [],
    };

    const online = await guardWithModel.adjustAsync(question, [criterionState], ["visual.tone"]);
    expect(online.rephrased).toBe(true);
    expect(online.text).toBe("Pick a concrete visual tone for this app.");

    const offlineGuard = new AntiNagGuard(new DeterministicClarifyRephraser());
    const offline = await offlineGuard.adjustAsync(question, [criterionState], ["visual.tone"]);
    expect(offline.rephrased).toBe(true);
    expect(offline.text).toContain("the visual tone");
  });

  it("deduplicates concurrent discovery.answer calls and flags contradictory delegated defaults", async () => {
    const profile = tempProfile("dc-dedup");
    const wsParent = makeTempDir("ws-dedup");
    const workspaceDir = path.join(wsParent, "horse-dedup");
    cleanups.push(async () => {
      fs.rmSync(wsParent, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    });

    const promptHandler = (request: ModelCompletionRequest): string => {
      if (request.promptId === "opening-review@1") {
        return JSON.stringify({
          rubrics: [],
          follow_up: { rubric: "opening.1", question: "What would you like to build?" },
          domains: [],
        });
      }
      if (request.promptId === "batch-resolve@1") {
        const criteria = JSON.parse(extractDataBlock(request.prompt, "criteria")) as Array<{
          id: string;
          questionId: string;
        }>;
        return JSON.stringify({
          proposals: criteria.map((c) => ({
            criterion: c.id,
            question: c.questionId,
            status: "missing",
            basis: null,
            value: null,
            evidence: [],
            rule: null,
            premises: [],
            delegation: null,
            conflict: null,
            missing_detail: "Unanswered",
          })),
          proposed_gaps: [],
        });
      }
      return "{}";
    };

    const { client } = await startTestDaemon({
      profile,
      pipe: uniquePipe("dc-dedup"),
      onPrompt: promptHandler,
    });

    await client.request("project.create", {
      workspaceDir,
      title: "Horse Tinder",
      workItemId: "WI-DEDUP",
    });

    // Trigger initial question card & autopilot to delegate actors.roles (single_role)
    await client.request("chat.send", {
      project: "m1",
      text: "Build horse tinder in the browser.",
      clauses: [],
    });
    await client.request("discovery.autopilot", {
      workItemId: "WI-DEDUP",
      enabled: true,
    });

    const snap = (await client.request("snapshot.get", {})) as {
      sections: { discovery: { currentCard: { questions: Array<{ questionId: string; optionsVersion: number; options: Array<{ id: string }> }> } | null } };
    };
    const firstQ = snap.sections.discovery.currentCard?.questions[0];
    expect(firstQ).toBeDefined();
    if (!firstQ) return;

    // Concurrent identical double-click answers must both succeed without Stale optionsVersion
    const [r1, r2] = await Promise.all([
      client.request("discovery.answer", {
        workItemId: "WI-DEDUP",
        questionId: firstQ.questionId,
        optionsVersion: firstQ.optionsVersion,
        selectedOptionIds: [firstQ.options[0]!.id],
      }),
      client.request("discovery.answer", {
        workItemId: "WI-DEDUP",
        questionId: firstQ.questionId,
        optionsVersion: firstQ.optionsVersion,
        selectedOptionIds: [firstQ.options[0]!.id],
      }),
    ]);
    expect((r1 as { accepted: boolean }).accepted).toBe(true);
    expect((r2 as { accepted: boolean }).accepted).toBe(true);

    // Free-text mentioning signups contradicts delegated actors.roles ("no login wall")
    const nextSnap = (await client.request("snapshot.get", {})) as {
      sections: { discovery: { currentCard: { questions: Array<{ questionId: string; optionsVersion: number }> } | null } };
    };
    const nextQ = nextSnap.sections.discovery.currentCard?.questions[0];
    if (nextQ) {
      const conflictRes = (await client.request("discovery.answer", {
        workItemId: "WI-DEDUP",
        questionId: nextQ.questionId,
        optionsVersion: nextQ.optionsVersion,
        freeText: "yah signups and accounts are required for owners",
      })) as { discovery: unknown };
      const parsed = DiscoverySnapshotSectionSchema.parse(conflictRes.discovery);
      expect(parsed.readiness.canStart.blockers.some((b) => b.criterionId === "actors.roles" && b.kind === "conflict")).toBe(true);
    }
  });
});

describe("discovery chat routing", () => {
  it("routes the Horse Tinder prompt through opening-review@1, delegation ledger, batch-resolve, and clarify@1 with zero HTML", async () => {
    const profile = makeTempDir("route");
    const promptIds: string[] = [];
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
    const kit = await inProcessDaemon({
      profileDir: profile,
      modelGateway: gateway,
      probeOnStartup: false,
      simTask: false,
      simStepMs: 0,
      handshakeMs: 500,
      diffNote: "discovery routing release",
    });
    try {
      await kit.hello();
      const workspaceDir = fakeProject("discovery-route-ws");
      const created = (await kit.call("project.create", {
        workspaceDir,
        title: "Horse Tinder",
        workItemId: "WI-horse",
      })) as { projectId?: string; project?: { projectId?: string } };
      const projectId = created.project?.projectId ?? created.projectId;
      expect(projectId).toBeTruthy();

      const response = (await kit.call("chat.send", {
        project: projectId,
        target: null,
        text: HORSE_TINDER_PROMPT,
        clauses: [],
      })) as ChatSendResponse;
      const snapshot = (await kit.call("snapshot.get", { project: projectId })) as SnapshotResponse;
      expect(response.accepted).toBe(true);
      expect(JSON.stringify(response)).not.toMatch(/<html/i);
      expect(JSON.stringify(snapshot)).not.toMatch(/<html/i);

      const discovery = DiscoverySnapshotSectionSchema.parse(snapshot.sections?.discovery);
      const projectInfo = ProjectSnapshotInfoSchema.parse(snapshot.sections?.project);
      const modelRouting = ModelRoutingSnapshotSectionSchema.parse(snapshot.sections?.models);
      expect(projectInfo.phase).toBe("discovering");
      expect(modelRouting.configured).toBe(true);
      expect(discovery.openingReview).not.toBeNull();
      expect(discovery.readiness.canStart.ready).toBe(false);
      expect(promptIds).toContain("opening-review@1");
      expect(promptIds).toContain("batch-resolve@1");
      expect(promptIds).toContain("clarify@1");
    } finally {
      await kit.close().catch(() => undefined);
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  });
});

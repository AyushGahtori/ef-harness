import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { NeedsYouWatcher } from "../src/server/needs-you.js";
import { PlanningFollower } from "../src/server/planning-follow.js";
import { cardToQuestion, type QuestionCard } from "../src/server/question-bridge.js";
import type { TurnOutcome } from "../src/server/turn.js";

class FakeClient extends EventEmitter {
  emitEvent(event: HarnessdEvent): void {
    this.emit("event", event);
  }
}

const sampleCard: QuestionCard = {
  batchId: "reopen-arch-1",
  status: "open",
  questions: [
    {
      questionId: "Q-ARCH-storage-mode",
      criterionId: "storage.mode",
      text: "Should tasks persist only in browser localStorage?",
      whyAsking: "Architecture synthesis detected an unresolved decision.",
      options: [
        { id: "clarify_explicit", label: "Provide clarification", recommended: true },
        { id: "use_recommended_default", label: "Use recommended architecture default", recommended: false },
      ],
      optionsVersion: 1,
      offerDefaultOrDefer: false,
      mustAsk: true,
    },
  ],
};

describe("reopened discovery question card visibility", () => {
  it("closes the live PlanningFollower turn and opens the native question dock on pipeline.reopen_discovery", async () => {
    const client = new FakeClient();
    const spoken: { sessionID: string; outcome: TurnOutcome }[] = [];
    const follower = new PlanningFollower({
      client: client as unknown as Pick<HarnessdClient, "on" | "off">,
      sessions: () => ["sess-1"],
      busy: () => false,
      speak: async (sessionID, outcome) => {
        spoken.push({ sessionID, outcome });
      },
      accepts: () => true,
      projectId: () => "proj-todo2",
      questionOffer: async (text, card) => ({
        text,
        question: { toolCallId: `ef-q-${card.batchId}`, input: cardToQuestion(card).input },
      }),
      log: () => undefined,
      now: () => 10_000,
    });
    follower.start();

    client.emitEvent({
      seq: 1,
      projectId: "proj-todo2",
      type: "pipeline.stage",
      payload: { projectId: "proj-todo2", stage: "architecture", status: "started" },
    });
    expect(follower.active).toBe(true);
    expect(spoken).toHaveLength(1);
    const followRun = spoken[0]!.outcome.follow;
    expect(followRun).toBeDefined();

    const lines: string[] = [];
    const endPromise = followRun!.run((line) => lines.push(line));

    client.emitEvent({
      seq: 2,
      projectId: "proj-todo2",
      type: "pipeline.reopen_discovery",
      payload: {
        projectId: "proj-todo2",
        stage: "architecture",
        criterionId: "storage.mode",
        reason: "Storage choice conflicts with backend requirement.",
        card: sampleCard,
      },
    });

    const outcome = await endPromise;
    expect(follower.active).toBe(false);
    expect(follower.questionOfferedAt).toBe(10_000);
    expect(outcome.text).toContain("Storage choice conflicts");
    expect(outcome.question?.input.questions).toHaveLength(1);
    expect(outcome.question?.input.questions[0]?.question).toBe(
      "Should tasks persist only in browser localStorage?",
    );
    follower.stop();
  });

  it("opens the question card via NeedsYouWatcher when discovery.card arrives outside an active run", async () => {
    const client = new FakeClient();
    const offered: { sessionID: string; text: string; card: QuestionCard }[] = [];
    const synthetics: string[] = [];
    const watcher = new NeedsYouWatcher(
      client as unknown as HarnessdClient,
      {
        projectId: () => "proj-todo2",
        projectTitle: () => "todo2",
        sessions: () => ["sess-1"],
        busy: () => false,
        lastTurnEndedAt: () => 0,
        postSynthetic: async (input) => {
          synthetics.push(input.text);
        },
        emit: async () => undefined,
        offerQuestion: async (sessionID, text, card) => {
          offered.push({ sessionID, text, card });
        },
      },
      () => undefined,
    );
    watcher.start();

    client.emitEvent({
      seq: 3,
      projectId: "proj-todo2",
      type: "discovery.card",
      payload: { projectId: "proj-todo2", card: sampleCard },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(offered).toHaveLength(1);
    expect(offered[0]?.sessionID).toBe("sess-1");
    expect(offered[0]?.card.batchId).toBe("reopen-arch-1");
    expect(synthetics).toEqual([]);
    watcher.stop();
  });
});

// covers: AREA-SWARM — discovery cache replay matches the cached baseline
import { afterEach, describe, expect, it } from "vitest";
import { DiscoveryPromptOrchestrator } from "@ef-harness/discovery/prompts/discovery-prompt-orchestrator.js";
import type { DiscoveryTurn } from "@ef-harness/discovery";
import { cacheRegressions, DISCOVERY_CACHE_BASELINE_PATH, readCacheBaseline, writeCacheBaseline } from "./cache-baseline.js";
import { createGatewayCacheHarness, type GatewayCacheHarness } from "./gateway-cache-harness.js";

const harnesses: GatewayCacheHarness[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.close();
});

/** What a developer says in each discovery turn (the SwipeMatch idea, talked through over ten turns). */
const DEVELOPER_TURNS = [
  "I want to build SwipeMatch, a mobile-first web app where people swipe through profiles of adopted rescue dogs and match with a shelter. Keep it simple at first, a deck of cards and a match list.",
  "Users sign in with email and a password. I do not want social login in the first release. Shelters get a separate login to publish dogs and answer match requests from adopters.",
  "A dog profile has a name, age, breed, size, a short story, up to five photos and the shelter it belongs to. Photos can be uploaded from the phone camera and must be resized before storage.",
  "Swiping right sends a match request, swiping left hides the dog for thirty days. The shelter sees requests in an inbox and can accept or decline with a short message back to the adopter.",
  "Use whatever database and hosting you think is best, I only care that it is cheap and that I can back it up. I would like a clear answer on the stack before we build anything at all.",
  "Notifications: an adopter should get an email when a shelter answers. No push notifications in version one, and no in-app chat, only the short message attached to the answer.",
  "Searching and filters: size, age range and distance from the adopter. The distance filter should use the postcode the adopter typed in at sign up, never the live location of the phone.",
  "Moderation: shelters are verified by hand by me before they can publish. Reported dogs are hidden until I look at them. I will do this in a simple admin page that only I can open.",
  "Accessibility matters, so every swipe also needs a button, and the app must work with a screen reader. Dark mode is nice to have but not required for the first release of the product.",
  "Privacy: adopters can delete their account and all their data from the settings page. We keep match history for the shelter for ninety days after an answer and then remove it completely.",
];

const CRITERIA = [
  "product.purpose", "product.audience", "auth.method", "auth.social", "auth.shelter_roles", "data.dog_profile", "data.photos",
  "flow.swipe_right", "flow.swipe_left", "flow.shelter_inbox", "stack.database", "stack.hosting", "stack.frontend", "notify.email",
  "notify.push", "search.filters", "search.distance", "moderation.verification", "moderation.reports", "a11y.screen_reader",
  "a11y.dark_mode", "privacy.delete_account", "privacy.retention", "ops.backup", "ops.cost",
].map((id, index) => ({ id, questionId: `Q${String(index + 1)}` }));

function turnsUpTo(count: number): DiscoveryTurn[] {
  return DEVELOPER_TURNS.slice(0, count).map((text, index) => ({ id: `turn-${String(index + 1).padStart(4, "0")}`, author: "developer" as const, text }));
}

/** A valid batch answer that leaves every criterion open. Turn 4's first reply is invalid on purpose, so a format repair is in the traffic. */
const VALID_ANSWER = JSON.stringify({
  proposals: CRITERIA.map((item) => ({
    criterion: item.id,
    question: item.questionId,
    status: "missing",
    basis: null,
    value: null,
    evidence: [],
    rule: null,
    premises: [],
    delegation: null,
    conflict: null,
    missing_detail: "still open",
  })),
  proposed_gaps: [],
});

function answerFor(callIndex: number): string {
  return callIndex === 3 ? "not json" : VALID_ANSWER;
}

async function runDiscovery(options: { readonly settleEveryTurn: boolean }) {
  const harness = createGatewayCacheHarness({ answer: (_role, index) => answerFor(index) });
  harnesses.push(harness);
  const models = await harness.gateway.discoveryModels();
  const orchestrator = new DiscoveryPromptOrchestrator(models);
  for (let count = 1; count <= DEVELOPER_TURNS.length; count += 1) {
    harness.state.now += 45_000; // a person thinking for under a minute between turns
    if (options.settleEveryTurn) harness.state.decisions[CRITERIA[count - 1]!.id] = `settled in turn ${String(count)}`;
    const turns = turnsUpTo(count);
    await orchestrator.runBatchResolve({
      transcript: turns.map((turn) => turn.text).join("\n\n"),
      turns,
      criteria: CRITERIA,
    });
  }
  return harness;
}

describe("discovery cache replay (simulated DeepSeek prefix cache, no network)", () => {
  it("hits at least 80% of the input tokens on discovery turns after the first, even when a decision settles every turn", async () => {
    const harness = await runDiscovery({ settleEveryTurn: true });
    expect(harness.calls.length).toBeGreaterThanOrEqual(DEVELOPER_TURNS.length + 1);
    const ratio = harness.ratio();
    if (process.env.EF_REPLAY_VERBOSE === "1") console.info(harness.calls.map((c) => `${c.role} in=${String(c.inputTokens)} hit=${String(c.hitTokens)}`).join("\n"));
    console.info(`discovery replay: simulated hit ratio ${(ratio * 100).toFixed(1)}% over ${String(harness.calls.length - 1)} calls after the first`);
    // The target is 80% (fusion plan 16.4). On this fixture the transcript and the turn list both grow every
    // turn and sit behind the cached part, so the ratio slowly falls as a discovery gets longer.
    expect(ratio).toBeGreaterThanOrEqual(0.8);

    // CI gate: no more than 5 points below the committed baseline. K0 measured 15.1% on this same fixture.
    const measured = { discoveryPrimary: ratio };
    if (process.env.EF_UPDATE_CACHE_BASELINE === "1") {
      writeCacheBaseline(measured, { fixture: "swipematch-discovery", file: DISCOVERY_CACHE_BASELINE_PATH });
    }
    expect(cacheRegressions(readCacheBaseline(DISCOVERY_CACHE_BASELINE_PATH), measured)).toEqual([]);
  });

  it("does not lose cache hits when decisions settle: appended deltas cost no more than no decisions", async () => {
    const settling = await runDiscovery({ settleEveryTurn: true });
    const still = await runDiscovery({ settleEveryTurn: false });
    expect(settling.ratio()).toBeGreaterThanOrEqual(still.ratio() - 0.05);
  });
});

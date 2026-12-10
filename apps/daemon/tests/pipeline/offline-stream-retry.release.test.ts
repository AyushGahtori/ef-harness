// covers: AREA-PLAN — stream_terminated retry (system tier, isolated file budget)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import type { SystemSkeleton } from "@ef-harness/planner";
import { NormalizedModelError, OpenAICompatibleChatAdapter } from "@ef-harness/worker-loop";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("offline-stream");

beforeAll(() => {
  process.env.EF_HARNESS_TEST_MAX_IDLE_MS = "50";
});
afterAll(() => {
  delete process.env.EF_HARNESS_TEST_MAX_IDLE_MS;
});

function twoWaveSkeleton(): SystemSkeleton {
  return {
    components: [{ id: "component:api", name: "api", boundary: "API", action: "keep" }],
    entities: [],
    contracts: [],
    rules: [],
    conventions: [],
    env_manifest: [],
    risks: [],
    topology: { directories: [], packages: [] },
    stack: [],
    auth: { model: "none", tenant: "t", session: "s", contract_id: "c" },
    feature_map: [],
    seams: [],
    diagrams: [],
    adrs: [],
    events: [],
    routes: [],
    error_envelope: "json",
    response_convention: "camelCase",
    rewrites: [],
  };
}

describe("Zero-token Offline Lifecycle system integration", () => {
  it("classifies stream_terminated and retries architecture at deepseek-flash without dropping max", async () => {
    const adapter = new OpenAICompatibleChatAdapter();
    const streamDropFetch: typeof fetch = async () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"planning..."}}]}\n\n'));
          controller.error(new TypeError("terminated"));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    };

    let caughtKind: string | null = null;
    try {
      for await (const ev of adapter.stream(
        {
          model: "deepseek-flash",
          profile: {
            id: "deepseek-flash",
            provider: "deepseek",
            family: "deepseek",
            contextWindow: 128_000,
            maxOutputTokens: 8_192,
            editFormat: "whole_file",
            supportsParallelToolCalls: false,
            supportsReasoningReplay: false,
            supportsStreamingToolArgs: true,
            toolCallReliabilityTier: "medium",
            supportsPromptCaching: true,
            supportsToolCalling: true,
            smallContext: false,
            routeConstraints: {
              protocol: "openai_compatible_chat",
              allowedRoutes: ["api_key"],
              requiresStoreFalse: false,
              requiresStreamTrue: true,
              omitPreviousResponseId: true,
              omitMaxOutputTokens: false,
              omitTemperature: true,
              functionToolsOnly: true,
              hostedToolsForbidden: true,
            },
          },
          route: "api_key",
          prefix: { zone1: "sys", zone2: "z2" },
          messages: [{ role: "user", text: "hi" }],
          tools: [],
          replayItems: [],
          reservedOutputTokens: 1_024,
          clientRequestId: "req-1",
          idempotencyKey: "idem-1",
          store: false,
          reasoningEffort: "max",
        },
        {
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-test",
          idleTimeoutMs: 50,
          signal: new AbortController().signal,
          fetchImpl: streamDropFetch,
        },
      )) {
        if (ev.type === "error") caughtKind = ev.error.kind;
      }
    } catch (error) {
      if (error instanceof NormalizedModelError) caughtKind = error.kind;
    }
    expect(caughtKind).toBe("stream_terminated");

    const gwEfforts: string[] = [];
    let gwCalls = 0;
    const gwFetch: typeof fetch = async (_input, init) => {
      gwCalls += 1;
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { reasoning_effort?: string };
      gwEfforts.push(String(body.reasoning_effort ?? "unset"));
      if (gwCalls === 1) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"planning..."}}]}\n\n'));
            controller.error(new TypeError("terminated"));
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      const sseOk = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(twoWaveSkeleton()) } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sseOk, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const gw = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: "sk-test-gw" },
      fetchImpl: gwFetch,
    });
    const turn = await gw.completeRoleTurn("planner", {
      zone2: "Return JSON",
      messages: [{ role: "user", text: "Architect SwipeMatch" }],
      expectJson: true,
      taskProfile: { kind: "architecture", criticality: "critical" },
    });
    expect(gwEfforts).toEqual(["max", "max"]);
    expect(turn.parsed).toBeTruthy();

    const { stateDb, projectId } = stateDbPool.open();
    bindKnowledgeGraph(stateDb);
    const fetchedUrls: string[] = [];
    let researcherCalls = 0;
    const research = new ResearchStage({
      network: "enabled",
      fetcher: {
        async fetchDocs(url) {
          fetchedUrls.push(url);
          return { ok: false, code: "fetch_failed", reason: "http_404", url };
        },
        async fetchCleanDoc(url) {
          fetchedUrls.push(url);
          return { ok: false, code: "fetch_failed", reason: "http_404", url };
        },
      },
      model: {
        async complete() {
          researcherCalls += 1;
          return { text: "{}" };
        },
      },
    });
    await research.run({
      stateDb,
      workItemId: "WI-SM",
      projectId,
      expandedSpec: {
        workItemId: "WI-SM",
        projectId,
        title: "SwipeMatch",
        profile: "web_saas",
        decisions: [
          {
            id: "D-stack",
            criterionId: "constraints.stack_preferences",
            title: "Stack",
            value: "Next.js, Firebase Auth, Firestore, Stripe checkout",
            basis: "explicit",
            specNodeId: "D-stack",
          },
        ],
        requirements: [
          {
            id: "REQ-CHECKOUT",
            text: "Checkout with Stripe",
            earsText: "When a user clicks Buy Now, the system shall create a Stripe checkout session.",
            basis: "explicit",
          },
        ],
        cells: [],
        touches: ["route", "interactive_ui"],
      } as never,
      network: "enabled",
    });
    expect(fetchedUrls.some((u) => u.includes("firebase.google.com") || u.includes("stripe.com"))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes("nodejs.org/api/firebase"))).toBe(false);
    expect(researcherCalls).toBe(0);
  });
});
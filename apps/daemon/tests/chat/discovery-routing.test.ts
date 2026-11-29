import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  DiscoverySnapshotSectionSchema,
  ModelRoutingSnapshotSectionSchema,
  ProjectSnapshotInfoSchema,
} from "@ef-harness/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, tempProfile, uniquePipe } from "../bootstrap/support.js";

const HORSE_TINDER_PROMPT =
  "Build Horse Tinder, a mobile-first web app for horse owners to browse and match horses. Two horses Buttercup and Duke should appear in the sample deck. Make it a simple website I can open in a browser. Choose the stack and the local storage yourself.";

interface ChatSendResponse {
  readonly accepted?: boolean;
  readonly reply?: string | null;
  readonly messages?: ReadonlyArray<{ readonly role: string; readonly text: string }>;
  readonly discovery?: unknown;
  readonly openingReview?: unknown;
  readonly questionCard?: unknown;
  readonly readiness?: unknown;
}

interface SnapshotResponse {
  readonly sections?: {
    readonly chat?: { readonly messages?: ReadonlyArray<{ readonly role: string; readonly text: string }> };
    readonly discovery?: unknown;
    readonly project?: unknown;
    readonly models?: unknown;
  };
}

function locateQuote(text: string, quote: string, turn = "turn-0001") {
  const start = text.indexOf(quote);
  if (start < 0) {
    throw new Error(`Quote not found in prompt: ${quote}`);
  }
  return { turn, start, end: start + quote.length, quote };
}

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

function buildDiscoveryCompletion(promptText: string): string {
  if (promptText.includes("prompt_id: opening-review@1")) {
    return JSON.stringify({
      rubrics: [
        {
          rubric: "opening.1",
          covered: ["purpose", "platform"],
          claims: [
            {
              criterion: "product.purpose",
              kind: "value",
              value: "Browse and match horses",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Build Horse Tinder, a mobile-first web app for horse owners to browse and match horses")],
            },
          ],
          smallest_gap: null,
        },
        {
          rubric: "opening.2",
          covered: ["audience"],
          claims: [
            {
              criterion: "product.audience",
              kind: "value",
              value: "horse owners",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "horse owners")],
            },
          ],
          smallest_gap: null,
        },
        {
          rubric: "opening.4",
          covered: ["acceptance_example"],
          claims: [
            {
              criterion: "workflows.primary",
              kind: "value",
              value: "Two horses Buttercup and Duke appear in the sample deck",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Two horses Buttercup and Duke should appear in the sample deck")],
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
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Choose the stack and the local storage yourself.")],
            },
          ],
          smallest_gap: null,
        },
      ],
      follow_up: null,
      domains: [
        {
          pack: "web",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "Make it a simple website I can open in a browser")],
          certain: true,
        },
      ],
    });
  }

  if (promptText.includes("prompt_id: batch-resolve@1")) {
    const rawCriteria = extractDataBlock(promptText, "criteria");
    const criteria = JSON.parse(rawCriteria) as Array<{ id: string; questionId: string }>;
    const proposals = criteria.map((criterion) => {
      if (criterion.id === "delivery.platform") {
        return {
          criterion: criterion.id,
          question: criterion.questionId,
          status: "settled",
          basis: "explicit",
          value: "mobile_first_web",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "Make it a simple website I can open in a browser")],
          rule: null,
          premises: [],
          delegation: null,
          conflict: null,
          missing_detail: null,
        };
      }
      if (criterion.id === "deploy.target") {
        return {
          criterion: criterion.id,
          question: criterion.questionId,
          status: "settled",
          basis: "explicit",
          value: "local_browser",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "open in a browser")],
          rule: null,
          premises: [],
          delegation: null,
          conflict: null,
          missing_detail: null,
        };
      }
      return {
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
        missing_detail: `Clarify ${criterion.id}`,
      };
    });
    return JSON.stringify({ proposals, proposed_gaps: [] });
  }

  if (promptText.includes("prompt_id: clarify@1")) {
    const rawQuestion = extractDataBlock(promptText, "question");
    const rawOptions = extractDataBlock(promptText, "options");
    const questionMeta = JSON.parse(rawQuestion) as { question_id: string; criterion: string };
    const options = JSON.parse(rawOptions) as Array<{ id: string; label: string; recommended?: boolean }>;
    return JSON.stringify({
      question_id: questionMeta.question_id,
      criterion: questionMeta.criterion,
      text: `For Horse Tinder, how should we handle ${questionMeta.criterion}?`,
      options: options.map((opt) => ({
        id: opt.id,
        label: opt.label,
        recommended: opt.recommended === true,
      })),
      free_text: true,
    });
  }

  return "<!DOCTYPE html><html><head><title>Horse Tinder</title></head><body><h1>Horse Tinder</h1></body></html>";
}

describe("chat.send discovery routing", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  it("routes the Horse Tinder prompt through opening-review@1, delegation ledger, batch-resolve, and clarify@1 with zero HTML", async () => {
    const seenPrompts: string[] = [];
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const parsed = JSON.parse(bodyText) as { messages?: Array<{ content?: string }> };
        const userMessage = parsed.messages?.map((m) => m.content ?? "").join("\n") ?? bodyText;
        seenPrompts.push(userMessage);
        const content = buildDiscoveryCompletion(userMessage);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ message: { content } }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const previousBaseUrl = process.env.EF_HARNESS_CHAT_BASE_URL;
    process.env.EF_HARNESS_CHAT_BASE_URL = `http://127.0.0.1:${String(port)}/v1/chat/completions`;

    const profile = tempProfile("discovery-routing");
    const pipe = uniquePipe("discovery-routing");
    const daemon = createHarnessDaemon({
      profileDir: profile,
      pipePath: pipe,
      daemonVersion: "0.0.0",
      sandboxTier: "C",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 40,
      diffNote: "discovery-routing test",
      largeDiffBytes: 0,
    });

    let client: PipeClient | null = null;
    cleanups.push(async () => {
      if (client) {
        client.close();
        client = null;
      }
      await daemon.shutdown("test").catch(() => undefined);
      if (previousBaseUrl === undefined) {
        delete process.env.EF_HARNESS_CHAT_BASE_URL;
      } else {
        process.env.EF_HARNESS_CHAT_BASE_URL = previousBaseUrl;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      fs.rmSync(profile, { recursive: true, force: true });
    });

    await daemon.start();
    const token = readSessionToken(path.join(profile, "session.token"));
    client = await PipeClient.connect(pipe, token);

    const saved = (await client.request("connections.saveKey", {
      projectId: "m1",
      label: "Loopback OpenAI",
      rawKey: ["sk-", "test", "-loopback-0001"].join(""),
      provider: "openai",
    })) as { outcome?: string };
    expect(saved.outcome).toBe("saved");

    const response = (await client.request("chat.send", {
      project: "m1",
      target: null,
      text: HORSE_TINDER_PROMPT,
      clauses: [],
    })) as ChatSendResponse;

    const snapshot = (await client.request("snapshot.get", { project: "m1" })) as SnapshotResponse;

    expect(response.accepted).toBe(true);

    const serializedResponse = JSON.stringify(response);
    const serializedSnapshot = JSON.stringify(snapshot);
    expect(serializedResponse).not.toMatch(/<!doctype/i);
    expect(serializedResponse).not.toMatch(/<html/i);
    expect(serializedSnapshot).not.toMatch(/<!doctype/i);
    expect(serializedSnapshot).not.toMatch(/<html/i);

    const discovery = DiscoverySnapshotSectionSchema.parse(snapshot.sections?.discovery);
    const projectInfo = ProjectSnapshotInfoSchema.parse(snapshot.sections?.project);
    const modelRouting = ModelRoutingSnapshotSectionSchema.parse(snapshot.sections?.models);

    expect(projectInfo.phase).toBe("discovering");
    expect(modelRouting.configured).toBe(true);
    expect(modelRouting.spentMicroUsd).toBeGreaterThan(0);

    expect(discovery.openingReview).not.toBeNull();
    expect(discovery.openingReview?.rubricsCovered).toEqual(
      expect.arrayContaining(["opening.1", "opening.2", "opening.4", "opening.5"]),
    );

    const stackDelegation = discovery.chosenForYou.find(
      (entry) => entry.criterionId === "constraints.stack_preferences",
    );
    expect(stackDelegation).toBeDefined();
    expect(stackDelegation?.basis).toBe("delegated");

    expect(discovery.currentCard).not.toBeNull();
    expect(discovery.currentCard?.questions.length).toBeGreaterThan(0);

    expect(discovery.readiness.known.explicitCount).toBeGreaterThanOrEqual(3);
    expect(discovery.readiness.known.delegatedCount).toBeGreaterThanOrEqual(1);
    expect(discovery.readiness.canStart.ready).toBe(false);

    expect(seenPrompts.some((p) => p.includes("prompt_id: opening-review@1"))).toBe(true);
    expect(seenPrompts.some((p) => p.includes("prompt_id: batch-resolve@1"))).toBe(true);
    expect(seenPrompts.some((p) => p.includes("prompt_id: clarify@1"))).toBe(true);
  }, 30_000);
});

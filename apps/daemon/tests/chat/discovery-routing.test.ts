import fs from "node:fs";
import http from "node:http";
import path from "node:path";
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
  readonly questions?: unknown;
}

interface SnapshotResponse {
  readonly sections?: {
    readonly chat?: { readonly messages?: ReadonlyArray<{ readonly role: string; readonly text: string }> };
    readonly discovery?: unknown;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

describe("chat.send discovery routing", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  it("routes the Horse Tinder prompt to structured discovery instead of raw HTML chatbot generation", async () => {
    const seenBodies: string[] = [];
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        seenBodies.push(bodyText);
        const isDiscoveryPrompt =
          bodyText.includes("opening-review@1") ||
          bodyText.includes("OpeningReview") ||
          bodyText.includes("clarify@1") ||
          bodyText.includes("rubricsCovered");
        const content = isDiscoveryPrompt
          ? JSON.stringify({
              contractId: "opening-review@1",
              evidence: [
                { rubricId: "opening.1", quote: "Build Horse Tinder, a mobile-first web app for horse owners" },
                { rubricId: "opening.4", quote: "Two horses Buttercup and Duke" },
              ],
              rubricsCovered: ["opening.1", "opening.4", "opening.5"],
              explicitValues: [],
              partialCriteria: [],
              acceptanceExamples: [],
              needsConfirmation: ["Confirm swipe actions and match persistence"],
              delegation: {
                scope: "Choose the stack and the local storage yourself.",
                limits: ["local-only", "browser"],
              },
            })
          : "<!DOCTYPE html><html><head><title>Horse Tinder</title></head><body><h1>Horse Tinder</h1></body></html>";
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { content } }] }));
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

    const structuredDiscovery =
      (isRecord(response.openingReview) && response.openingReview) ||
      (isRecord(response.discovery) && response.discovery) ||
      (isRecord(response.questionCard) && response.questionCard) ||
      (Array.isArray(response.questions) && response.questions.length > 0 ? response.questions : null) ||
      (isRecord(snapshot.sections?.discovery) && snapshot.sections.discovery) ||
      null;

    expect(structuredDiscovery).not.toBeNull();
  }, 30_000);
});

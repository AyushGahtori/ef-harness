// covers: AREA-CHAT — M1: "hi" is answered without a model and never becomes a project
import { describe, expect, it } from "vitest";
import { triageMessage } from "../../src/chat/intake-triage.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";

const gateway = { routingSummary: () => ({ configured: false }) } as unknown as ModelGateway;
const sort = (text: string) => triageMessage(gateway, { text, pending: [], history: [] });

describe("a sorting call that fails", () => {
  const failing = (error: Error) =>
    triageMessage(
      {
        routingSummary: () => ({ configured: true }),
        adapterForRole: () => ({ completeJson: () => Promise.reject(error) }),
      } as unknown as ModelGateway,
      { text: "a to-do list", pending: [], history: [] },
    );

  it("says what is wrong with the connection and what to do", async () => {
    for (const [error, words] of [
      [new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND api.example.com") }), "could not reach your AI connection"],
      [new Error("The provider did not answer (401)."), "the key is wrong or has no credit"],
      [new Error("The provider did not answer (429)."), "too many requests"],
    ] as const) {
      const sorted = await failing(error);
      expect(sorted, error.message).toMatchObject({ kind: "talk" });
      expect((sorted as { reply: string }).reply).toContain(words);
      expect((sorted as { reply: string }).reply).toContain("send your message again");
    }
  });

  it("stays undecided when the model only answered badly", async () => {
    expect(await failing(new Error("The provider returned a reply that was not JSON."))).toEqual({ kind: "unknown", failed: true });
  });
});

describe("small talk", () => {
  it("is talk, and anything with a request in it is not decided by the greeting rule", async () => {
    for (const text of ["hi", "Hello there!", "thanks."]) expect((await sort(text)).kind, text).toBe("talk");
    for (const text of ["hi, build me a shop", "thanks, now add dark mode"]) expect((await sort(text)).kind, text).toBe("unknown");
  });
});

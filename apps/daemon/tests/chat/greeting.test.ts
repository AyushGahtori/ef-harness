// covers: AREA-CHAT — M1: "hi" is answered without a model and never becomes a project
import { describe, expect, it } from "vitest";
import { triageMessage } from "../../src/chat/intake-triage.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";

const gateway = { routingSummary: () => ({ configured: false }) } as unknown as ModelGateway;
const sort = (text: string) => triageMessage(gateway, { text, pending: [], history: [] });

describe("small talk", () => {
  it("is talk, and anything with a request in it is not decided by the greeting rule", async () => {
    for (const text of ["hi", "Hello there!", "thanks."]) expect((await sort(text)).kind, text).toBe("talk");
    for (const text of ["hi, build me a shop", "thanks, now add dark mode"]) expect((await sort(text)).kind, text).toBe("unknown");
  });
});

// covers: AREA-PLAN — task texts are written for every way of being signed in; only with nothing connected are they not
import { describe, expect, it } from "vitest";
import { ModelGateway, type ModelGatewayOptions } from "../../src/models/model-gateway.js";

const signIns: readonly (readonly [string, ModelGatewayOptions, boolean])[] = [
  ["a saved key", { providerOverride: { provider: "openai", apiKey: "test-key" } }, true],
  ["a model signed in to in OpenCode, with no key", { roleModels: { taskAuthor: "opencode:anthropic/some-model" } }, true],
  ["an own address for the model", { providerOverride: { provider: "custom", apiKey: "test-key", customBaseUrl: "http://127.0.0.1:1/v1" } }, true],
  ["nothing connected", {}, false],
];

describe("the sign-in check before task texts are written", () => {
  it.each(signIns)("%s", async (_name, options, writes) => {
    const asked = new ModelGateway(options).probeSavedProviderKey();
    if (writes) await expect(asked).resolves.toBeUndefined();
    else await expect(asked).rejects.toThrow();
  });
});

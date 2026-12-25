// covers: AREA-CHAT — every way an AI connection fails has its own plain sentence, without the provider's raw answer
import { describe, expect, it } from "vitest";
import { failureHint } from "@ef-harness/shared-contracts";
import { isLocalChatNotice, safeChatFailure } from "../../src/chat/send-chat.js";
import { chatNoReplyError } from "../../src/discovery/discovery-controller-support.js";
import { ModelGatewayError, ModelUnavailableError, providerFailureLead } from "../../src/models/model-gateway.js";

const RAW = '{"error":{"message":"raw-provider-answer sk-test-000000000000"}}';
const fromGateway = (kind: string, httpStatus: number) =>
  new ModelGatewayError(`${providerFailureLead({ kind, httpStatus }, "anthropic")}${RAW}`, "provider_error");

const CASES: readonly (readonly [string, Error, RegExp])[] = [
  ["a refused key", fromGateway("auth", 401), /refused the key\. Open System, Connections/],
  ["no money left", fromGateway("billing", 402), /no money left\. Add credit/],
  ["money gone, sent as 429", new Error("429 insufficient_quota: You exceeded your current quota"), /no money left/],
  ["too many requests", fromGateway("rate_limit", 429), /too many requests\. Wait a minute/],
  ["too many requests from the app's model", new Error("429 Too Many Requests: rate limit exceeded"), /too many requests/],
  ["no internet", new ModelGatewayError("Cannot connect to API: getaddrinfo ENOTFOUND api.example.com", "provider_error"), /Check your internet/],
  ["an unknown model", new ModelUnavailableError("model-x", "openai", null), /does not have the chosen model\. Choose another one under System, Connections/],
];

describe("a failed message", () => {
  it.each(CASES)("says what happened and what to do for %s", (_name, error, words) => {
    for (const said of [safeChatFailure(error), chatNoReplyError(error).message, failureHint(error.message)]) {
      if (error.name === "ModelUnavailableError" && said === error.message) continue;
      expect(said).toMatch(words);
      expect(said).not.toMatch(/raw-provider-answer|sk-test|It said|HTTP|api\.example/);
    }
    expect(isLocalChatNotice(`${safeChatFailure(error)} The message is saved.`)).toBe(true);
  });

  it("never passes on what the provider answered, also for a failure it cannot name", () => {
    expect(safeChatFailure(fromGateway("context_overflow", 400))).toBe("The request is too long for this model.");
  });

  it("does not take a task about credit cards or a network for a connection trouble", () => {
    const message = 'Task "Add the credit card form" needs a model of the network page.';
    expect(failureHint(message)).toBe(message);
  });
});

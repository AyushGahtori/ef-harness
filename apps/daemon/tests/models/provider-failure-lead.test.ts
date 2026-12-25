// A provider's refusal reaches the person with what to do, and planning still sorts it correctly.
import { describe, expect, it } from "vitest";
import { providerFailureLead } from "../../src/models/model-gateway.js";
import { failureKind } from "../../src/pipeline/failure-kind.js";

describe("provider failure text", () => {
  it("says a key was refused, and planning treats it as an account problem, not a passing one", () => {
    const text = `${providerFailureLead({ kind: "auth", httpStatus: 401 }, "anthropic")}invalid x-api-key`;
    expect(text).toBe("Anthropic refused the key. Check or replace it under System, Connections. (HTTP 401) It said: invalid x-api-key");
    expect(failureKind(text)).toBe("account");
  });

  it("names an empty account and a rate limit differently", () => {
    expect(failureKind(providerFailureLead({ kind: "billing", httpStatus: 402 }, "deepseek"))).toBe("account");
    expect(failureKind("Spending cap reached: $10.16 of $10.00 used on this project. Raise the cap to continue.")).toBe("account");
    expect(failureKind(providerFailureLead({ kind: "rate_limit", httpStatus: 429 }, "openai"))).toBe("transient");
    expect(providerFailureLead({ kind: "malformed_request", httpStatus: 400 }, "openai")).toBe("");
  });
});

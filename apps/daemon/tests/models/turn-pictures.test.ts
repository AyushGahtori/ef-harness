// covers: AREA-CHAT — a picture reaches a model that reads it, and one that cannot says so
import { describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";

type Message = { readonly text: string; readonly images?: unknown };
const seen: Array<readonly Message[]> = [];
function gatewayFor(refuses: boolean) {
  const gateway = createModelGateway({ providerOverride: { provider: "openai", apiKey: ["sk-", "test", "-pictures"].join("") } });
  // The one place every call goes through: what it is given is what a provider would be sent.
  (gateway as unknown as { completeRoleTurnOnce: (role: string, input: { messages: readonly Message[] }) => Promise<unknown> }).completeRoleTurnOnce = async (_role, input) => {
    seen.push(input.messages);
    if (refuses && input.messages.some((message) => message.images)) throw new Error("this model does not support image input");
    return { text: "ok" };
  };
  return gateway;
}
const picture = { mimeType: "image/png", base64: "aGk=" };
const ask = { messages: [{ role: "user" as const, text: "What is this?" }], snapshot: "project" as const, feature: "chat", stage: "chat" as const };

describe("pictures on a message", () => {
  it("are on the newest user message while the turn runs, and gone after", async () => {
    const gateway = gatewayFor(false);
    seen.length = 0;
    gateway.setTurnPictures([picture]);
    await gateway.adapterForRole("planner").completeTurn(ask);
    expect(seen[0]!.at(-1)!.images).toEqual([picture]);
    gateway.setTurnPictures([]);
    await gateway.adapterForRole("planner").completeTurn(ask);
    expect(seen[1]!.at(-1)!.images).toBeUndefined();
  });

  it("are left out for a model that refuses them, and it is told to say so", async () => {
    const gateway = gatewayFor(true);
    seen.length = 0;
    gateway.setTurnPictures([picture]);
    await expect(gateway.adapterForRole("planner").completeTurn(ask)).resolves.toMatchObject({ text: "ok" });
    expect(seen.at(-1)!.at(-1)!.text).toContain("cannot look at pictures");
  });
});

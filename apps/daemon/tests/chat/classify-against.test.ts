// covers: AREA-CHAT — a change that turns an earlier answer round is named with the person's own sentence
import { describe, expect, it } from "vitest";
import { classifyMessage } from "../../src/chat/classify-message.js";

const input = { text: "Customers should sign in before they order.", building: false, tasks: [], said: ["I sell bread. Customers need no account."] };
const gateway = (value: object) => ({ adapterForRole: () => ({ completeJson: async () => ({ parsed: value }) }) }) as unknown as Parameters<typeof classifyMessage>[0];

describe("a change against an earlier answer", () => {
  it("carries the sentence the person really wrote, and nothing the model made up", async () => {
    const quoted = await classifyMessage(gateway({ kind: "change", targets: [], against: "customers need no account" }), input);
    expect(quoted.against).toBe("Customers need no account.");
    const invented = await classifyMessage(gateway({ kind: "change", targets: [], against: "Nobody may ever sign in." }), input);
    expect(invented.against).toBeUndefined();
    const added = await classifyMessage(gateway({ kind: "add", targets: [] }), input);
    expect(added.against).toBeUndefined();
  });
});

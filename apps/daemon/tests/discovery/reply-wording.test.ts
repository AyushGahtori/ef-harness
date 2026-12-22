// covers: AREA-DISCOVERY — the reply in the chat names things in plain words: no ids, and the count is said once
import { describe, expect, it } from "vitest";
import { formatDiscoveryReply } from "../../src/discovery/discovery-controller-support.js";

describe("the discovery reply", () => {
  it("shows no ids and says the count once", () => {
    const readiness = { known: { settledTotal: 2, activeDenominator: 18 }, canStart: { ready: false, headline: "2 of 18 settled · 9 open" } };
    const card = { questions: [{ questionId: "Q-CORE-AUDIENCE", text: "Who will use this first?" }] };
    const reply = formatDiscoveryReply(null, ["product.purpose"], card as never, readiness as never, () => "Main product goal");
    expect(reply).toContain("Chosen for you (delegated): Main product goal.");
    expect(reply).toContain("Next question: Who will use this first?");
    expect(reply).not.toContain("product.purpose");
    expect(reply).not.toContain("Q-CORE");
    expect(reply.match(/2 of 18|2\/18/g)).toHaveLength(1);
  });
});

// covers: AREA-PLAN — the limit on open writes is said with its numbers, to the workers and in the risks
import { describe, expect, it } from "vitest";
import { buildingBlocks } from "../../src/phase0/handlers.js";
import { withOwnRisks } from "../../src/system-arch/risk-cover.js";

const contract = { id: "contract:book", producer: "F-a", method: "POST", route: "/api/bookings", statuses: [{ code: 201 }] };
const vague = { id: "risk:flood", text: "Someone sends many booking requests.", mitigation: "The server refuses an address that sends too many in a short time" };
const guess = { id: "risk:guess", text: "Someone guesses the password.", mitigation: "Too many wrong passwords are refused." };

describe("too many saves", () => {
  it("is one of the shared building blocks, with the numbers and the code", () => {
    const lines = buildingBlocks({ database: true, routes: true }).filter((line) => line.startsWith("Too many saves"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("100 saves in 10 minutes for each address, then answers 429 TOO_MANY_REQUESTS");
    expect(buildingBlocks({ database: true, routes: true, saveLimit: false }).join(" ")).not.toContain("tooManySaves");
  });

  it("is what a risk that names no number says", () => {
    const [flood, password] = withOwnRisks({ contracts: [contract], entities: [], risks: [{ ...vague, covers: [contract.id] }, guess] }, { dataFile: false, overWifi: false, saveLimit: true });
    expect(flood!.mitigation).toBe("The server refuses an address that sends too many in a short time. The limit is 100 saves in 10 minutes for each address.");
    expect(password).toEqual(guess);
    const [own] = withOwnRisks({ contracts: [contract], entities: [], risks: [] }, { dataFile: false, overWifi: false, saveLimit: true });
    expect(own!.mitigation).toContain("100 saves in 10 minutes");
    expect(withOwnRisks({ contracts: [contract], entities: [], risks: [] }, { dataFile: false, overWifi: false })[0]!.mitigation).toContain("Accepted");
  });
});

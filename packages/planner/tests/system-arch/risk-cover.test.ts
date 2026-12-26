// covers: AREA-PLAN — every open write address and every table about people has a risk, and nothing is promised for nobody
import { describe, expect, it } from "vitest";
import { DATA_FILE_STEP, missingRisks, openWrites, uncovered, withOwnRisks, type CoverPlan } from "../../src/system-arch/risk-cover.js";

const contract = (id: string, method: string, route: string, ...codes: number[]) => ({ id, producer: "F-Orders", method, route, statuses: codes.map((code) => ({ code })) });
const plan: CoverPlan = {
  contracts: [
    contract("contract:create-order", "POST", "/api/orders", 201, 400),
    contract("contract:list-orders", "GET", "/api/orders", 200),
    contract("contract:change-order", "PATCH", "/api/orders/:id", 200, 401),
    contract("contract:sign-in", "POST", "/api/owner/sign-in", 200, 401),
    contract("contract:sign-out", "DELETE", "/api/session", 200),
  ],
  entities: [
    { id: "entity:Order", table: "orders", owner: "F-Orders", columns: ["id", "customer_name", "phone", "status"] },
    { id: "entity:Product", table: "products", owner: "F-Products", columns: ["id", "name"] },
  ],
  risks: [],
};

describe("the risks no app may leave unsaid", () => {
  it("counts what a stranger can write to, the way in too", () => {
    expect(openWrites(plan.contracts).map((one) => one.id)).toEqual(["contract:create-order", "contract:sign-in"]);
  });

  it("asks the architect by id", () => {
    expect(missingRisks(plan)[0]!.ids).toEqual(["contract:create-order", "contract:sign-in", "entity:Order"]);
  });

  it("takes a risk that covers the id, or says the address or the table and what it keeps", () => {
    const risks = [
      { id: "risk:a", text: "Made-up orders", mitigation: "Accepted: the owner cancels them.", covers: ["contract:create-order"] },
      { id: "risk:b", text: "Guessing at /api/owner/sign-in", mitigation: "Accepted: nothing slows it." },
      { id: "risk:c", text: "Names and phone numbers in orders can be read.", mitigation: "The owner keeps the computer private." },
    ];
    expect(uncovered({ ...plan, risks })).toEqual({ writes: [], tables: [] });
    // A risk with no way of meeting it says too little.
    expect(uncovered({ ...plan, risks: [{ id: "risk:a", text: "Made-up orders", covers: ["contract:create-order"] }] }).writes).toHaveLength(2);
  });

  it("says what is left as accepted or as the owner's step", () => {
    const risks = withOwnRisks(plan, { dataFile: true, overWifi: true });
    const all = risks.map((risk) => `${risk.id} ${risk.mitigation ?? ""}`).join("\n");
    expect(all).toMatch(/risk:open-create-order Accepted/);
    expect(all).toMatch(/risk:details-orders The owner's own step/);
    expect(all).toMatch(/risk:open-wifi The owner's own step/);
    expect(all).toContain(DATA_FILE_STEP);
    expect(uncovered({ ...plan, risks })).toEqual({ writes: [], tables: [] });
  });

  it("replaces a promise about restoring that nobody keeps", () => {
    const promised = { id: "risk:data-loss", text: "The database file is lost.", mitigation: "Restore is tested once before launch." };
    const risks = withOwnRisks({ ...plan, risks: [promised] }, { dataFile: true, overWifi: false });
    expect(risks[0]).toMatchObject({ id: "risk:data-loss", mitigation: DATA_FILE_STEP });
    expect(risks.map((risk) => risk.mitigation).join(" ")).not.toMatch(/tested/);
  });

  it("gives the copy-the-file text to the risk about losing the data file and to no other", () => {
    const booking = { id: "risk:cancel", text: "A cancelled booking cannot be restored.", mitigation: "The page asks before cancelling." };
    const reads = { id: "risk:names", text: "Whoever gets the data file can read the names.", mitigation: "The owner keeps the computer private." };
    const risks = withOwnRisks({ ...plan, risks: [booking, reads] }, { dataFile: true, overWifi: false });
    expect(risks.slice(0, 2)).toEqual([booking, reads]);
    expect(risks.find((risk) => risk.id === "risk:data-file")?.mitigation).toBe(DATA_FILE_STEP);
  });
});

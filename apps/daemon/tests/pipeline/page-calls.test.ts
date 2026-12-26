// covers: AREA-PLAN — a page that changes another feature's thing is planned with that address in hand
import { describe, expect, it } from "vitest";
import { buildFeatureArchitectureContext } from "../../src/pipeline/planning-stage-support.js";

const contract = (id: string, featureId: string, method: string, route: string, consumers: string[] = []) => ({ id, featureId, method, route, consumers, schemaName: id, requestType: "{}", responseType: "{}", statuses: [{ code: 200, when: "done" }] });

const context = (calls: readonly string[]) =>
  buildFeatureArchitectureContext({
    feature: { id: "F-Attendance", title: "Attendance", requirementIds: [], dependsOn: [] },
    contracts: [contract("contract:change-training", "F-Trainings", "PATCH", "/api/trainings/:id", ["F-Trainings"]), contract("contract:set-answer", "F-Attendance", "PUT", "/api/trainings/:id/answer")],
    facts: { stack: [], conventions: [], adrs: [] },
    upstream: [],
    exportsByFeature: new Map(),
    screens: [{ route: "/trainings/:id", purpose: "One training", calls }],
  } as never).consumedEndpoints!.map((endpoint) => endpoint.contractId);

describe("the addresses a feature is planned with", () => {
  it("include what its own pages call, also when the contract does not name the feature", () => {
    expect(context(["contract:set-answer", "contract:change-training"])).toEqual(["contract:change-training"]);
  });

  it("leave out what no page of it calls", () => {
    expect(context(["contract:set-answer"])).toEqual([]);
  });
});

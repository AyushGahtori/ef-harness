import { describe, expect, it } from "vitest";
import { impossibleSteps } from "../../src/feature-plan/journey-coverage.js";
import type { JourneyStep } from "../../src/feature-plan/journey-steps.js";

const post = (path: string, body?: string): JourneyStep => ({ do: "request", method: "POST", path, ...(body === undefined ? {} : { body }) });
const status = (code: number): JourneyStep => ({ do: "expectStatus", status: code });

describe("journey steps that no correct app can pass", () => {
  it("names an id nothing created, an early {id} and a placeholder nothing fills", () => {
    const found = impossibleSteps([post("/api/loans", '{"toolId":"t-1"}'), status(201), post("/api/loans/:loanId/return")]);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("t-1");
    expect(found[1]).toContain(":loanId");
    expect(impossibleSteps([post("/api/tools/{id}/hide")])[0]).toContain("before any request");
  });

  it("names a success status the contract does not answer", () => {
    const contracts = [{ id: "contract:add", title: "Add", entryPoint: "", schemaName: "", route: "/api/tools", method: "POST", statuses: [{ code: 201, when: "added" }] }];
    expect(impossibleSteps([post("/api/tools"), status(200)], contracts)[0]).toContain("answers 201");
    expect(impossibleSteps([post("/api/tools"), status(401)], contracts)).toEqual([]);
    expect(impossibleSteps([post("/api/tools"), status(201)], contracts)).toEqual([]);
  });

  it("accepts an id that was answered, one the journey sent itself, and a made-up one that should be refused", () => {
    expect(impossibleSteps([post("/api/tools", '{"name":"Saw"}'), status(201), post("/api/loans", '{"toolId":"{id}"}'), status(201), post("/api/loans/{id}/return")])).toEqual([]);
    expect(impossibleSteps([post("/api/tools", '{"toolId":"t-1"}'), post("/api/loans", '{"toolId":"t-1"}')])).toEqual(expect.arrayContaining([expect.stringContaining("Step 1")]));
    expect(impossibleSteps([post("/api/loans", '{"toolId":"t-9"}'), status(404)])).toEqual([]);
  });
});

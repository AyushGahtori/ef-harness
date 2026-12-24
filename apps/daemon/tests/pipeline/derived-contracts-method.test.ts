// covers: AREA-PIPELINE — a route the architecture names without a method does not become a GET that nobody planned
import { expect, it } from "vitest";
import { derivedHttpContracts } from "../../src/pipeline/architecture-contracts.js";

const derive = (names: Array<{ kind: string; value: string; method?: string }>) =>
  derivedHttpContracts({
    features: [{ id: "F-Tasks", names }],
    existing: [
      { id: "contract:restore-task", route: "/api/tasks/:id/restore", method: "POST" },
      { id: "contract:get-task", route: "/api/tasks/:id", method: "GET" },
    ],
  }).map((contract) => contract.route);

it("takes the contract that already covers the path", () => {
  expect(derive([{ kind: "http_route", value: "/api/tasks/{taskId}/restore" }])).toEqual([]);
});

it("still adds a route no contract covers, and a method that was asked for by name", () => {
  expect(derive([{ kind: "http_route", value: "/api/reports" }])).toEqual(["GET /api/reports"]);
  expect(derive([{ kind: "http_route", value: "GET /api/tasks/:id/restore" }])).toEqual(["GET /api/tasks/:id/restore"]);
});

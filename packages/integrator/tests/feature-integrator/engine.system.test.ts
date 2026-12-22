// covers: AREA-VERIFY — squashes a wired feature with EF trailers and reaches DONE only when all 7 conditions hold
import { describe, expect, it } from "vitest";
import { listingWiring } from "./listing-wiring.js";
import { FeatureIntegratorEngine, INTEGRATION_REF, InMemoryFeatureLifecycle, featureRef, parseEfTrailers } from "../../src/feature-integrator/index.js";
import type {
  FeatureIntegrationRequest,
  LeafCommitInput,
  SealedCheck,
  ViewportCheck,
} from "../../src/feature-integrator/index.js";
import { commitMessage, commitParents, revParse } from "../../src/feature-integrator/git.js";
import { commitAll, initRepo, pointRef, removeRepo, wiringNeed } from "./git-fixture.js";

function viewports(): ViewportCheck[] {
  return [
    { id: "ui-mobile", width: 375, render: () => ({ text: "Menu", overflow: false, tapTargetPx: 48 }) },
    { id: "ui-desktop", width: 1440, render: () => ({ text: "Menu", overflow: false, tapTargetPx: 48 }) },
  ];
}

function leafFile(name: string): string {
  return `export const ${name} = ${JSON.stringify(name)};\n`;
}

async function prepare(
  featureId: string,
  files: { taskId: string; path: string; text: string; scope: string; need: LeafCommitInput["wiringNeeds"][number] }[],
) {
  const repo = await initRepo();
  const base = await commitAll(repo, "main", { "README.md": "base\n" }, "base");
  await pointRef(repo, INTEGRATION_REF, base);
  await pointRef(repo, featureRef(featureId), base);
  const leaves: LeafCommitInput[] = [];
  for (const file of files) {
    const sha = await commitAll(repo, file.taskId, { [file.path]: file.text }, file.taskId, base);
    leaves.push({
      taskId: file.taskId,
      sha,
      objective: `Deliver ${file.taskId}`,
      requirementIds: [`R-${file.taskId}`],
      checkIds: [`AC-${file.taskId}`],
      writeScope: [file.scope],
      wiringNeeds: [file.need],
    });
  }
  const lifecycle = new InMemoryFeatureLifecycle();
  lifecycle.init(featureId, 3);
  return { repo, base, leaves, lifecycle };
}

function request(
  prepared: Awaited<ReturnType<typeof prepare>>,
  featureId: string,
  overrides: Partial<FeatureIntegrationRequest> = {},
): FeatureIntegrationRequest {
  const sealed: SealedCheck = {
    id: "sealed-routes",
    run(snapshot) {
      const text = snapshot.files.get("src/routes.ts") ?? "";
      const pass = text.includes('"/menu"') && text.includes('"/orders"');
      return { pass, observed: pass ? "wired" : "missing" };
    },
  };
  return {
    repoPath: prepared.repo,
    featureId,
    expectedEpoch: 3,
    holder: "feature-author",
    mode: "m2_sequential",
    history: "squash",
    harnessVersion: "0.0.0",
    leaves: prepared.leaves,
    sealedChecks: [sealed],
    seamJourneys: [
      {
        id: "journey-shop",
        templateId: "S-02",
        steps: [
          {
            kind: "http",
            method: "GET",
            path: "/menu",
            expectStatus: 200,
            expectingTask: "T-Order",
            body: null,
            expectBodyIncludes: null,
          },
          {
            kind: "http",
            method: "GET",
            path: "/orders",
            expectStatus: 200,
            expectingTask: "T-Menu",
            body: null,
            expectBodyIncludes: null,
          },
        ],
      },
    ],
    viewportChecks: viewports(),
    requirements: [
      { id: "R-T-Menu", checkStatus: "pass", waiverApproved: false },
      { id: "R-T-Order", checkStatus: "pass", waiverApproved: false },
    ],
    tasks: [],
    earlierRegressions: [],
    openContractChangeRequestIds: [],
    accessibilityClean: true,
    layoutClean: true,
    lifecycle: prepared.lifecycle,
    ...overrides,
  };
}

function shopLeaves(): Parameters<typeof prepare>[1] {
  return [
    {
      taskId: "T-Menu",
      path: "src/features/menu/menu.ts",
      text: leafFile("menu"),
      scope: "src/features/menu/**",
      need: wiringNeed({ kind: "route", path: "/menu", taskId: "T-Menu", component: "MenuPage" }),
    },
    {
      taskId: "T-Order",
      path: "src/features/order/order.ts",
      text: leafFile("order"),
      scope: "src/features/order/**",
      need: wiringNeed({ kind: "route", path: "/orders", taskId: "T-Order", component: "OrdersPage" }),
    },
  ];
}

describe("feature integrator engine (system core)", () => {
  it("squashes a wired feature with EF trailers and reaches DONE only when all 7 conditions hold", async () => {
    const prepared = await prepare("F-Menu", shopLeaves());
    try {
      const result = await new FeatureIntegratorEngine({ wiring: listingWiring() }).integrate(request(prepared, "F-Menu"));
      expect(result.status).toBe("done");
      expect(result.featureState).toBe("DONE");
      expect(result.phase).toBe("INTEGRATING");
      expect(result.wiringTaskId).toBe("wiring-F-Menu");
      expect((await prepared.lifecycle.read("F-Menu")).state).toBe("DONE");
      expect(result.commitSha).toBeTruthy();
      expect(await revParse(prepared.repo, INTEGRATION_REF)).toBe(result.integrationSha);
      const message = await commitMessage(prepared.repo, result.commitSha ?? "");
      const trailers = parseEfTrailers(message);
      expect(trailers).toEqual({
        feature: "F-Menu",
        tasks: ["T-Menu", "T-Order"],
        requirements: ["R-T-Menu", "R-T-Order"],
        checksPassed: result.trailers?.checksPassed,
        harnessVersion: "0.0.0",
      });
      expect(trailers?.checksPassed).toMatch(/^[0-9a-f]{64}$/);
      expect(await commitParents(prepared.repo, result.commitSha ?? "")).toEqual([prepared.base]);
      expect(result.output).toMatchObject({ wiring_done: ["wiring-F-Menu"] });
      expect(result.redBeforeGreen[0]).toEqual({
        checkId: "sealed-routes",
        basePassed: false,
        featurePassed: true,
      });
    } finally {
      removeRepo(prepared.repo);
    }
  });
});

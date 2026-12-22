// covers: WP8 completeness gate (G1-G6), fixture from the Swipe Shop plan
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkPlanCompleteness,
  entryPointKind,
  expectsProse,
  nextRouteFile,
  type GateTask,
  type PlanCompletenessInput,
} from "../../src/graph-compiler/plan-completeness-gate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const swipeShop = JSON.parse(
  fs.readFileSync(path.join(here, "../fixtures/swipe-shop-completeness.json"), "utf8"),
) as PlanCompletenessInput;

function task(overrides: Partial<GateTask> & { id: string }): GateTask {
  return {
    title: overrides.id,
    featureId: "F-Core",
    writeScope: [],
    contractIds: [],
    dependsOn: [],
    exports: [],
    consumedExports: [],
    checks: [],
    ...overrides,
  };
}

describe("Swipe Shop fixture", () => {
  const failures = checkPlanCompleteness(swipeShop);

  it("reports the two contracts no task produces, each naming its owning feature", () => {
    const g1 = failures.filter((failure) => failure.rule === "G1");
    expect(g1.map((failure) => [failure.subject, failure.featureId]).sort()).toEqual([
      ["contract:onboarding-profile", "F-Onboarding"],
      ["contract:waitlist-create", "F-Engagement"],
    ]);
  });

  it("reports the missing pages and routes with the file each one needs", () => {
    const reveal = failures.find((failure) => failure.rule === "G2" && failure.subject === "/reveal/:matchId");
    expect(reveal).toBeDefined();
    expect(reveal!.featureId).toBe("F-Matches");
    expect(reveal!.message).toContain("src/app/reveal/[matchId]/page.tsx");
    for (const page of ["/onboarding", "/settings", "/swipe", "/passed", "/matches", "/orders", "/login"]) {
      expect(failures.some((failure) => failure.rule === "G2" && failure.subject === page), page).toBe(true);
    }
    expect(failures.some((failure) => failure.rule === "G2" && failure.subject === "/api/waitlist" && failure.featureId === "F-Engagement")).toBe(true);
  });

  it("reports the three LEAFGROUP tasks (047-049 in the plan), each naming its feature", () => {
    const g3 = failures.filter((failure) => failure.rule === "G3");
    expect(g3.map((failure) => [failure.subject, failure.featureId]).sort()).toEqual([
      ["task-F-Engagement-LEAFGROUP-009", "F-Engagement"],
      ["task-F-Onboarding-LEAFGROUP-010", "F-Onboarding"],
      ["task-F-Onboarding-LEAFGROUP-011", "F-Onboarding"],
    ]);
  });

  it("names a feature on every failure, and runs G5 and G6 only on what was given", () => {
    expect(failures.length).toBeGreaterThan(0);
    for (const failure of failures) expect(failure.featureId, failure.message).not.toBe("");
    expect(failures.some((failure) => failure.rule === "G5" || failure.rule === "G6")).toBe(false);
  });
});

describe("clean plan", () => {
  const clean: PlanCompletenessInput = {
    framework: "Next.js",
    contracts: [{ id: "contract:auth-session", producer: "F-Auth" }],
    routes: [
      { featureId: "F-Auth", kind: "page_route", value: "/login" },
      { featureId: "F-Auth", kind: "http_route", value: "/api/auth/session" },
    ],
    tasks: [
      task({
        id: "auth-session",
        featureId: "F-Auth",
        writeScope: ["src/app/api/auth/session/route.ts", "src/app/login/page.tsx"],
        contractIds: ["contract:auth-session"],
        exports: ["sessionContext"],
        checks: [{ id: "c1", entryPoint: "src/features/auth/session.test.ts", expected: '{"uid":"uid-7"}' }],
      }),
      task({
        id: "deck",
        featureId: "F-Swipe-Deck",
        writeScope: ["src/app/swipe/**"],
        dependsOn: ["auth-session"],
        consumedExports: ["sessionContext"],
        checks: [{ id: "c2", entryPoint: "POST /api/swipes", expected: '{"status":201}' }],
      }),
    ],
  };

  it("passes with no failures", () => {
    expect(checkPlanCompleteness(clean)).toEqual([]);
  });
});

describe("G2 file mapping", () => {
  it("maps a Next.js page and a route handler, turning :param into [param] and the root into app/page", () => {
    expect(nextRouteFile({ featureId: "F", kind: "page_route", value: "/reveal/:matchId" })).toBe("src/app/reveal/[matchId]/page.tsx");
    expect(nextRouteFile({ featureId: "F", kind: "http_route", value: "/api/matches/:id" })).toBe("src/app/api/matches/[id]/route.ts");
    expect(nextRouteFile({ featureId: "F", kind: "page_route", value: "/" })).toBe("src/app/page.tsx");
  });

  it("accepts a directory glob in a write scope", () => {
    const failures = checkPlanCompleteness({
      framework: "Next.js",
      contracts: [],
      routes: [{ featureId: "F-Matches", kind: "page_route", value: "/reveal/:matchId" }],
      tasks: [task({ id: "reveal", featureId: "F-Matches", writeScope: ["src/app/reveal/**"] })],
    });
    expect(failures).toEqual([]);
  });

  it("on another stack accepts a route named by a write scope or exercised by a task check", () => {
    const routes = [{ featureId: "F-Auth", kind: "http_route" as const, value: "/api/auth/session" }];
    const named = checkPlanCompleteness({ framework: "Express", contracts: [], routes, tasks: [task({ id: "s", featureId: "F-Auth", writeScope: ["server/auth/session.ts"] })] });
    expect(named.map((failure) => failure.rule)).toEqual(["G2"]);
    const withRoute = checkPlanCompleteness({ framework: "Express", contracts: [], routes, tasks: [task({ id: "s", featureId: "F-Auth", writeScope: ["/api/auth/session"] })] });
    expect(withRoute).toEqual([]);
    const checked = checkPlanCompleteness({
      framework: "Express",
      contracts: [],
      routes,
      tasks: [
        task({
          id: "s",
          featureId: "F-Auth",
          writeScope: ["server/auth/session.ts"],
          checks: [{ id: "c1", entryPoint: "GET /api/auth/session", expected: "200" }],
        }),
      ],
    });
    expect(checked).toEqual([]);
    const wrongFeature = checkPlanCompleteness({
      framework: "Express",
      contracts: [],
      routes,
      tasks: [task({ id: "s", featureId: "F-Other", checks: [{ id: "c1", entryPoint: "GET /api/auth/session", expected: "200" }] })],
    });
    expect(wrongFeature.map((failure) => failure.rule)).toEqual(["G2"]);

    const hashRouteCovered = checkPlanCompleteness({
      framework: "React",
      contracts: [],
      routes: [{ featureId: "F-List", kind: "page_route" as const, value: "#/list" }],
      tasks: [
        task({
          id: "list-ui",
          featureId: "F-List",
          checks: [{ id: "c-list", entryPoint: "/list role=main[name=list]", expected: "visible" }],
        }),
      ],
    });
    expect(hashRouteCovered).toEqual([]);
  });

  it("reads a route written with its method or hash as the same path a write scope names", () => {
    // The repair counts these as covered, so the gate must too, or the run can never pass.
    for (const value of ["GET /api/items", "#/api/items"]) {
      const failures = checkPlanCompleteness({
        framework: "Express",
        contracts: [],
        routes: [{ featureId: "F-Items", kind: "http_route", value }],
        tasks: [task({ id: "items", featureId: "F-Items", writeScope: ["src/api/items.ts"] })],
      });
      expect(failures, value).toEqual([]);
    }
  });
});

describe("G4 consumes without a dependency", () => {
  const producer = task({ id: "core", featureId: "F-Core", exports: ["errorEnvelope"] });

  it("fails when the consumer neither depends on the producer nor reaches it", () => {
    const failures = checkPlanCompleteness({ contracts: [], routes: [], tasks: [producer, task({ id: "wiring", featureId: "F-Core", consumedExports: ["errorEnvelope"] })] });
    expect(failures.map((failure) => [failure.rule, failure.subject])).toEqual([["G4", "wiring <- core"]]);
  });

  it("passes through a chain of dependencies", () => {
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [producer, task({ id: "middle", dependsOn: ["core"] }), task({ id: "wiring", consumedExports: ["errorEnvelope"], dependsOn: ["middle"] })],
    });
    expect(failures).toEqual([]);
  });

  it("does not hang on a dependency cycle, and still fails the unrelated consumer", () => {
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [
        producer,
        task({ id: "a", dependsOn: ["b"] }),
        task({ id: "b", dependsOn: ["a"] }),
        task({ id: "wiring", consumedExports: ["errorEnvelope"], dependsOn: ["a"] }),
      ],
    });
    expect(failures.map((failure) => failure.subject)).toEqual(["wiring <- core"]);
  });

  it("does nothing when no task consumes an export", () => {
    expect(checkPlanCompleteness({ contracts: [], routes: [], tasks: [producer] })).toEqual([]);
  });
});

describe("G5 entry points and prose expectations", () => {
  it("classifies a module file, METHOD /path, /path, and a bare name", () => {
    expect(entryPointKind("src/features/auth/session.test.ts")).toBe("module");
    expect(entryPointKind("POST /api/swipes")).toBe("route");
    expect(entryPointKind("/api/swipes")).toBe("route");
    expect(entryPointKind("applyMigrations")).toBe("other");
  });

  it("calls a sentence of five or more plain words prose, and code or short text not prose", () => {
    expect(expectsProse("Shoppers see the deck within two seconds on phones.")).toBe(true);
    expect(expectsProse('{"status":201}')).toBe(false);
    expect(expectsProse("Choice 1 succeeds")).toBe(false);
    expect(expectsProse("applied remaining with the migration_id value")).toBe(false);
  });

  it("fails a bare entry point, and a module check that expects prose; a route check may expect anything", () => {
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [
        task({
          id: "t",
          checks: [
            { id: "bare", entryPoint: "applyMigrations", expected: "{}" },
            { id: "prose", entryPoint: "src/x.test.ts", expected: "Shoppers see the deck within two seconds on phones." },
            { id: "ok", entryPoint: "src/x.test.ts", expected: "{}" },
            { id: "route", entryPoint: "POST /api/x", expected: "Shoppers see the deck within two seconds on phones." },
          ],
        }),
      ],
    });
    expect(failures.map((failure) => [failure.rule, failure.subject])).toEqual([
      ["G5", "bare"],
      ["G5", "prose"],
    ]);
  });
});

describe("G5 exported names are module calls", () => {
  it("accepts a bare name that a task exports, from any feature; fails an unknown bare name and a prose expectation on a known one", () => {
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [
        task({ id: "core-session", featureId: "F-Core", exports: ["sessionContext"] }),
        task({
          id: "deck",
          featureId: "F-Deck",
          checks: [
            { id: "known", entryPoint: "sessionContext", expected: '{"uid":"u1"}' },
            { id: "unknown", entryPoint: "ghostCall", expected: '{"uid":"u1"}' },
            { id: "known-prose", entryPoint: "sessionContext", expected: "Signed in shoppers see the deck on their phones." },
          ],
        }),
      ],
    });
    expect(failures.map((failure) => [failure.rule, failure.subject, failure.featureId])).toEqual([
      ["G5", "unknown", "F-Deck"],
      ["G5", "known-prose", "F-Deck"],
    ]);
  });
});

describe("G6 capabilities", () => {
  it("runs only on capabilities passed in, and fails one that no task names", () => {
    const none = checkPlanCompleteness({ contracts: [], routes: [], tasks: [] });
    expect(none).toEqual([]);
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [task({ id: "catalog", title: "Product catalog" })],
      capabilities: [
        { id: "refunds", featureId: "F-Checkout", keywords: ["refund"] },
        { id: "rate-limit", featureId: "F-Auth", keywords: ["rate limit", "ratelimit"] },
      ],
    });
    expect(failures.map((failure) => [failure.rule, failure.subject, failure.featureId])).toEqual([
      ["G6", "refunds", "F-Checkout"],
      ["G6", "rate-limit", "F-Auth"],
    ]);
  });

  it("passes when a task title or write scope names the capability", () => {
    const failures = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [task({ id: "refund-webhook", title: "Handle a Stripe refund webhook", featureId: "F-Checkout" })],
      capabilities: [{ id: "refunds", featureId: "F-Checkout", keywords: ["refund"] }],
    });
    expect(failures).toEqual([]);
  });
});

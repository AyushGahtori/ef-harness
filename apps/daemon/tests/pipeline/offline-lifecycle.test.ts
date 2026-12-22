// covers: AREA-PLAN — offline lifecycle fast checks (no heavy planning)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCorpusPacks } from "@ef-harness/discovery/corpus-loader/load.js";
import { parseProjectLocalCriticOutput } from "@ef-harness/discovery/prompts/project-local-critic.js";
import { repositoryCorpusRoot } from "@ef-harness/discovery/corpus-loader/paths.js";
import {
  classifyEntryPoint,
  deriveStubPath,
  materializeContractStubs,
  type AcceptanceCheckSpec,
} from "../../src/execution/acceptance-checks.js";
import { useTestClock } from "@ef-harness/test-kit/clock.js";

useTestClock();

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-e2e-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

describe("Zero-token Offline Lifecycle fast replay", () => {
  it("Workstream 1: preserves colliding project-local critic questions and loads real rules-seams corpus without warnings", () => {
    const rawCriticJson = JSON.stringify({
      questions: [
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-1",
          title: "Product supply model",
          question: "Who supplies products in the SwipeMatch deck?",
          why_it_matters: "Determines seller onboarding vs seeded catalog.",
          risk_tier: "high",
          options: [
            { id: "curated", label: "Admin-curated catalog", consequence: "Single vendor feed", recommended: true },
            { id: "sellers", label: "Third-party sellers", consequence: "Requires seller onboarding", recommended: false },
          ],
        },
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-2",
          title: "Over-budget swipe behavior",
          question: "What happens when a user swipes right on an over-budget item?",
          why_it_matters: "Core game loop and price secrecy rule.",
          risk_tier: "critical",
          options: [
            { id: "toast", label: "Show over-budget toast without exact price", consequence: "Instant feedback", recommended: true },
            { id: "silent", label: "Silently drop", consequence: "Keeps price hidden", recommended: false },
          ],
        },
        {
          criterion_id: "project.shopswipe",
          question_id: "Q-PROJ-3",
          title: "Server-side price stripping",
          question: "Should product prices be stripped from swipe API responses?",
          why_it_matters: "Prevents devtools price leak.",
          risk_tier: "critical",
          options: [
            { id: "server_strip", label: "Strip price on server DTO", consequence: "True secrecy", recommended: true },
            { id: "client_hide", label: "Hide in UI only", consequence: "Faster but inspectable", recommended: false },
          ],
        },
      ],
    });
    const drops: string[] = [];
    const parsed = parseProjectLocalCriticOutput(
      JSON.parse(rawCriticJson),
      new Set(["product.purpose", "auth.needed"]),
      [],
      (drop) => drops.push(drop.reason),
    );
    expect(parsed.questions.length).toBe(3);
    expect(new Set(parsed.questions.map((q) => q.criterion_id)).size).toBe(3);
    expect(drops).toEqual([]);

    const loaded = loadCorpusPacks(repositoryCorpusRoot());
    expect(loaded.seams.length).toBeGreaterThan(0);
    expect(loaded.rules.length).toBeGreaterThan(0);
  });

  it("Workstream 4: classifies checks and materializes contract stubs", async () => {
    const apiSpec: AcceptanceCheckSpec = {
      checkId: "chk-api-checkout",
      checkVersion: 1,
      requirementId: "REQ-CHECKOUT",
      visibility: "visible",
      kind: "api",
      surface: "api",
      entryPoint: "POST /api/checkout",
      input: '{"amount":100}',
      expected: 201,
      assertion: "POST /api/checkout returns 201",
    };
    const uiSpec: AcceptanceCheckSpec = {
      checkId: "chk-ui-swipe",
      checkVersion: 1,
      requirementId: "REQ-CATALOG",
      visibility: "visible",
      kind: "ui",
      surface: "browser",
      entryPoint: "role=button[name=Like]",
      input: "click",
      expected: "Liked",
      assertion: "Button shows Liked",
    };
    expect(classifyEntryPoint(apiSpec.entryPoint, apiSpec.surface)).toBe("http_route");
    expect(classifyEntryPoint(uiSpec.entryPoint, uiSpec.surface)).toBe("ui_selector");

    const ws = makeTempDir("checks");
    const stubRel = deriveStubPath(apiSpec, ws);
    expect(stubRel).toBe("src/app/api/checkout/route.ts");

    const stubs = materializeContractStubs(ws, [apiSpec, uiSpec]);
    // The API check gets a route stub. The screen check gets none: a browser runs it against the built page.
    expect(stubs.length).toBe(1);
  });
});
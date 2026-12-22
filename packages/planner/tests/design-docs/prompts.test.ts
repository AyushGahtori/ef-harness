import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DESIGN_DOC_MINIMUM_WORDS,
  DESIGN_DOC_PROMPT_VERSION,
  DESIGN_DOC_ROLE_PROMPT,
  DESIGN_DOC_STYLE_GUIDE,
  DESIGN_DOC_TEMPLATES,
  buildDesignDocumentBundle,
  conciseProjectTitle,
  designDocumentInstruction,
} from "../../src/design-docs/index.js";
import {
  ARCHITECTURE_REFERENCE_SAMPLE,
  FEATURE_REFERENCE_SAMPLE,
  PLAN_REFERENCE_SAMPLE,
} from "../../src/design-docs/reference-samples.js";
import { swipeFixture } from "../task-author/fixture.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

describe("design document prompt", () => {
  it("keeps the voice and section templates fixed and versioned", () => {
    expect(DESIGN_DOC_PROMPT_VERSION).toBe("design-doc@1");
    expect(DESIGN_DOC_ROLE_PROMPT).toContain("one complete Markdown file");
    expect(DESIGN_DOC_ROLE_PROMPT).toContain("one level-one heading");
    expect(DESIGN_DOC_MINIMUM_WORDS.architecture).toBeGreaterThanOrEqual(900);
    expect(DESIGN_DOC_MINIMUM_WORDS.feature).toBeGreaterThanOrEqual(500);
    expect(DESIGN_DOC_MINIMUM_WORDS.plan).toBeGreaterThanOrEqual(600);
    for (const kind of ["architecture", "feature", "plan"] as const) {
      for (const heading of DESIGN_DOC_TEMPLATES[kind]) {
        expect(DESIGN_DOC_STYLE_GUIDE).toContain(`## ${heading}`);
      }
    }
    expect(DESIGN_DOC_STYLE_GUIDE).toContain("What can go wrong");
    expect(DESIGN_DOC_STYLE_GUIDE).toContain("Research and evidence");
    expect(DESIGN_DOC_STYLE_GUIDE).toContain("Never mention the authoring tool");
  });

  it("embeds the reference documents' voice, including their failure and research sections", () => {
    const architecture = fs.readFileSync(path.join(REPO_ROOT, "architecture.md"), "utf8");
    const provider = fs.readFileSync(path.join(REPO_ROOT, "provider-connections.md"), "utf8");
    const roadmap = fs.readFileSync(path.join(REPO_ROOT, "roadmap.md"), "utf8");

    expect(architecture).toContain("A developer can describe a project for an hour");
    expect(architecture).toContain("[Editable Mermaid](harness-architecture.mmd)");
    expect(architecture).toContain(
      "[Review decisions and failure scenarios](architecture-review-decisions.md)",
    );
    expect(provider).toContain("## Decisions in plain words");
    expect(provider).toContain("## Edge cases");
    expect(provider).toContain("## What to test");
    expect(provider).toContain("Editable Mermaid");
    expect(roadmap).toContain("de-risked stages");
    expect(roadmap).toContain("**Rule:** a milestone's features ship");

    expect(ARCHITECTURE_REFERENCE_SAMPLE).toContain(
      "A developer can describe a project for an hour",
    );
    expect(ARCHITECTURE_REFERENCE_SAMPLE).toContain(
      "[Review decisions and failure scenarios](architecture-review-decisions.md)",
    );
    expect(FEATURE_REFERENCE_SAMPLE).toContain("## Decisions in plain words");
    expect(FEATURE_REFERENCE_SAMPLE).toContain("## Edge cases");
    expect(FEATURE_REFERENCE_SAMPLE).toContain("## What to test");
    expect(PLAN_REFERENCE_SAMPLE).toContain("de-risked stages");
    expect(PLAN_REFERENCE_SAMPLE).toContain("**Rule:** a milestone's features ship");
    expect(DESIGN_DOC_STYLE_GUIDE).toContain(ARCHITECTURE_REFERENCE_SAMPLE);
    expect(DESIGN_DOC_STYLE_GUIDE).toContain(FEATURE_REFERENCE_SAMPLE);
    expect(DESIGN_DOC_STYLE_GUIDE).toContain(PLAN_REFERENCE_SAMPLE);
  });

  it("turns the structured plan into architecture, feature and plan documents", () => {
    const bundle = buildDesignDocumentBundle(swipeFixture(), {
      projectTitle: "Swipe matching web app",
    });
    expect(bundle.documents.map((document) => document.path)).toEqual([
      "ARCHITECTURE.md",
      "features/F-Platform.md",
      "features/F-Auth.md",
      "features/F-Deck.md",
      "features/F-Checkout.md",
      "master-plan.md",
    ]);
    expect(bundle.documents[0]?.title).toBe("Swipe matching web app architecture");
    expect(bundle.documents.at(-1)?.title).toBe("Swipe matching web app implementation plan");

    const shared = bundle.shared as {
      project: { title: string; shortTitle: string };
      features: readonly { id: string }[];
      contracts: readonly { id: string }[];
      entities: readonly { id: string }[];
      decisions: readonly { id: string }[];
      flows: readonly { id: string }[];
      research: readonly unknown[];
      process: { integrationBranch: string };
    };
    expect(JSON.stringify(bundle.shared)).toContain("Swipe matching web app");
    expect(shared.project.title).toBe("Swipe matching web app");
    expect(shared.features).toHaveLength(4);
    expect(shared.contracts).toHaveLength(4);
    expect(shared.entities).toHaveLength(4);
    expect(shared.decisions).toHaveLength(1);
    expect(shared.flows).toHaveLength(1);
    expect(shared.research).toEqual([]);
    expect(shared.process.integrationBranch).toBe("harness/integration");

    const architecture = bundle.documents[0]!;
    const architecturePaths = architecture.facts.paths as {
      features: Record<string, string>;
      diagrams: Record<string, string>;
    };
    expect(architecturePaths.features["F-Auth"]).toBe("features/F-Auth.md");
    expect(architecturePaths.diagrams["architecture-overview"]).toBe(
      "diagrams/architecture-overview.mmd",
    );
    const architectureInstruction = designDocumentInstruction(architecture);
    expect(architectureInstruction).toContain("<document_facts>");
    expect(architectureInstruction).toContain("shared project brief");
    expect(architectureInstruction).toContain('"features"');

    const auth = bundle.documents.find((document) => document.id === "feature:F-Auth")!;
    const authFacts = auth.facts as {
      feature: {
        id: string;
        title: string;
        dependsOn: readonly { id: string; docPath?: string }[];
      };
      tasks: readonly { taskFile?: string; title: string }[];
      contracts: { owned: readonly unknown[]; consumed: readonly unknown[] };
      paths: {
        architecture: string;
        tasks: Record<string, string>;
        diagrams: Record<string, string>;
      };
    };
    expect(auth.title).toBe("Auth feature");
    expect(authFacts.feature.dependsOn).toContainEqual({
      id: "F-Platform",
      title: "Platform feature",
      docPath: "F-Platform.md",
    });
    expect(authFacts.tasks).toHaveLength(3);
    expect(authFacts.tasks.every((task) => task.taskFile?.startsWith("../tasks/"))).toBe(true);
    expect(
      Object.values(authFacts.paths.tasks).every((taskPath) => taskPath.startsWith("../tasks/")),
    ).toBe(true);
    expect(Object.keys(authFacts.paths.tasks)).toHaveLength(3);
    expect(authFacts.contracts.owned.map((item) => (item as { id: string }).id)).toContain(
      "contract:auth",
    );
    expect(authFacts.contracts.consumed.map((item) => (item as { id: string }).id)).toContain(
      "contract:platform",
    );
    expect(authFacts.paths.architecture).toBe("../ARCHITECTURE.md");
    expect(authFacts.paths.diagrams["dependency-graph"]).toBe("../diagrams/dependency-graph.mmd");

    const plan = bundle.documents.at(-1)!;
    const planFacts = plan.facts as {
      waves: readonly unknown[];
      phase0: unknown;
      budget: { currency: string };
      tasks: readonly { taskFile?: string }[];
      paths: { tasks: Record<string, string> };
    };
    expect(planFacts.waves.length).toBeGreaterThanOrEqual(4);
    expect(planFacts.phase0).not.toBeNull();
    expect(planFacts.budget.currency).toBe("usd");
    expect(planFacts.tasks.every((task) => task.taskFile?.startsWith("tasks/"))).toBe(true);
    expect(Object.keys(planFacts.paths.tasks).length).toBe(planFacts.tasks.length);
    expect(designDocumentInstruction(plan)).toContain("implementation plan");
  });

  it("shortens a long developer request into a product title without losing its noun phrase", () => {
    expect(
      conciseProjectTitle(
        "Build me a small to-do list web app with two pages, the list and an about page",
      ),
    ).toBe("Small to-do list web app");
    expect(conciseProjectTitle("Create a CRM for freelancers with invoices and reminders.")).toBe(
      "CRM for freelancers",
    );
    expect(conciseProjectTitle("")).toBe("This product");
  });
});

import { describe, expect, it } from "vitest";
import {
  DESIGN_DOC_MINIMUM_PARAGRAPHS,
  DESIGN_DOC_MINIMUM_WORDS,
  DESIGN_DOC_TEMPLATES,
  type DesignDocumentKind,
} from "../../src/design-docs/index.js";
import { validateDesignDocument } from "../../src/design-docs/validate.js";

const SENTENCE =
  "A reader can follow the user action, the data it writes, the contract it calls and the visible result without opening another file, which is the point of writing this section down for the next engineer.";

function goodDocument(kind: DesignDocumentKind): string {
  const links =
    kind === "architecture"
      ? "[Features](features/F-Auth.md) · [Plan](master-plan.md) · [Architecture graph](diagrams/architecture-overview.mmd)"
      : kind === "feature"
        ? "[Architecture](../ARCHITECTURE.md) · [Task](../tasks/001-auth.md) · [Dependency graph](../diagrams/dependency-graph.mmd)"
        : "[Architecture](ARCHITECTURE.md) · [Features](features/F-Auth.md) · [Task](tasks/001-auth.md) · [Graph](diagrams/dependency-graph.mmd)";
  const sections = DESIGN_DOC_TEMPLATES[kind]
    .map((heading) => `## ${heading}\n\n${SENTENCE}\n\n${SENTENCE}\n\n${SENTENCE}`)
    .join("\n\n");
  return `# A complete ${kind} document\n\nA new engineer can read this document and know why this part of the product exists. ${links}.\n\n${sections}\n`;
}

describe("design document contract", () => {
  it("accepts a complete document of each kind", () => {
    for (const kind of ["architecture", "feature", "plan"] as const) {
      const result = validateDesignDocument(kind, goodDocument(kind));
      expect(result.problems, kind).toEqual([]);
      expect(result.ok, kind).toBe(true);
      expect(result.words, kind).toBeGreaterThanOrEqual(DESIGN_DOC_MINIMUM_WORDS[kind]);
      expect(result.paragraphs, kind).toBeGreaterThanOrEqual(DESIGN_DOC_MINIMUM_PARAGRAPHS[kind]);
    }
  });

  it("rejects the data-summary feature file the renderer used to produce", () => {
    const summary = [
      "# F-Auth",
      "",
      "## Purpose",
      "",
      "Authentication.",
      "",
      "## Owned endpoints",
      "",
      "- contract:auth",
      "",
      "## Tasks",
      "",
      "| Task | Scope |",
      "| --- | --- |",
      "| 001 | login |",
      "",
      "## Seams",
      "",
      "- contract:auth-session",
    ].join("\n");
    const result = validateDesignDocument("feature", summary);
    expect(result.ok).toBe(false);
    expect(result.problems).toContain('missing required heading "## Decisions in plain words"');
    expect(result.problems.join(" ")).toContain("words");
    expect(result.problems.join(" ")).toContain("required link");
  });

  it("finds a missing required section", () => {
    const result = validateDesignDocument(
      "feature",
      goodDocument("feature").replace("## How we verify it", "## Verification"),
    );
    expect(result.ok).toBe(false);
    expect(result.problems).toContain('missing required heading "## How we verify it"');
  });

  it("finds a missing required link", () => {
    const result = validateDesignDocument(
      "architecture",
      goodDocument("architecture").replace(
        "[Architecture graph](diagrams/architecture-overview.mmd)",
        "the graph",
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.problems).toContain("missing required link to a diagram (.mmd)");
  });

  it("rejects a placeholder outside the open-questions section but allows TBD there and allows domain TODO words", () => {
    const outside = goodDocument("feature").replace(
      "## How we verify it",
      "## How we verify it\n\nTODO: fill this in.",
    );
    expect(validateDesignDocument("feature", outside).problems).toContain(
      "the document leaves a TODO/TBD outside the open-questions section",
    );
    const domainWord = goodDocument("feature").replace(
      "## How it works",
      "## How it works\n\nThe TODO app stores each task with a due date and status via `todo-server` and [Task 13](../tasks/013-todo-page-template.md).",
    );
    expect(validateDesignDocument("feature", domainWord).problems).not.toContain(
      "the document leaves a TODO/TBD outside the open-questions section",
    );
    const inside = goodDocument("feature").replace(
      "## Open questions and not in scope",
      "## Open questions and not in scope\n\nTBD: choose the date format before the build.",
    );
    const result = validateDesignDocument("feature", inside);
    expect(result.problems, result.problems.join("; ")).not.toContain(
      "the document leaves a TODO/TBD outside the open-questions section",
    );
  });

  it("rejects broken relative links when knownPaths is supplied", () => {
    const broken = goodDocument("architecture").replace(
      "[Features](features/F-Auth.md)",
      "[Features](features/F-Auth.md) · [Ghost](features/F-DoesNotExist.md)",
    );
    const result = validateDesignDocument("architecture", broken, {
      knownPaths: new Set([
        "ARCHITECTURE.md",
        "master-plan.md",
        "features/F-Auth.md",
        "diagrams/architecture-overview.mmd",
      ]),
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("features/F-DoesNotExist.md");
  });

  it("rejects leaked planner bookkeeping", () => {
    expect(
      validateDesignDocument(
        "feature",
        goodDocument("feature").replace(SENTENCE, "This task comes from LEAFGROUP-001."),
      ).ok,
    ).toBe(false);
    expect(
      validateDesignDocument(
        "feature",
        goodDocument("feature").replace(SENTENCE, "Value: [object Object]."),
      ).ok,
    ).toBe(false);
  });

  it("rejects the authoring tool's name and a copied reference title", () => {
    const fromTool = goodDocument("architecture").replace(
      "# A complete architecture document",
      "# EF Harness architecture",
    );
    expect(validateDesignDocument("architecture", fromTool).problems).toContain(
      "the authoring tool leaked into the document; it must describe only this product",
    );
    const copied = goodDocument("architecture").replace(
      "# A complete architecture document",
      "# Coding harness architecture",
    );
    expect(validateDesignDocument("architecture", copied).problems).toContain(
      "the document copied the reference sample instead of describing this product",
    );
  });

  it("removes a short preamble and an outer Markdown fence", () => {
    const fenced = `Here is the document:\n\n\`\`\`markdown\n${goodDocument("plan")}\`\`\`\n`;
    const result = validateDesignDocument("plan", fenced);
    expect(result.markdown.startsWith("# A complete plan document\n")).toBe(true);
    expect(result.ok, result.problems.join("; ")).toBe(true);
  });

  it("requires a title and refuses a JSON object as the document", () => {
    expect(
      validateDesignDocument("feature", JSON.stringify({ blocks: [{ heading: "Purpose" }] })).ok,
    ).toBe(false);
    expect(
      validateDesignDocument("feature", goodDocument("feature").replace(/^# .+\n\n/, "")).ok,
    ).toBe(false);
  });
});

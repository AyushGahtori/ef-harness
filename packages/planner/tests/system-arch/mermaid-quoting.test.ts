// covers: BUG-024 — flowchart labels quoted and escaped, digit-leading ids renamed, so the real parser accepts them
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { quoteFlowchartLabels, verifyMermaidSyntax } from "../../src/system-arch/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("quoteFlowchartLabels (BUG-024)", () => {
  it("quotes a label that holds a semicolon, and the real parser accepts it", async () => {
    const source = "flowchart LR\n  A[Foo; Bar] --> B";
    const quoted = quoteFlowchartLabels(source);
    expect(quoted).toContain('A["Foo; Bar"]');
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("quotes a label that holds braces, which the parser rejects unquoted", async () => {
    const source = "flowchart LR\n  B[x {y}] --> C";
    expect((await verifyMermaidSyntax(source)).ok).toBe(false);
    const quoted = quoteFlowchartLabels(source);
    expect(quoted).toContain('B["x {y}"]');
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("escapes angle brackets as entity codes", async () => {
    const quoted = quoteFlowchartLabels("flowchart LR\n  C[a <b>] --> D");
    expect(quoted).toContain('C["a #lt;b#gt;"]');
    expect(quoted).not.toMatch(/C\["[^"]*[<>]/);
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("escapes a double quote inside a label as #quot;", async () => {
    const quoted = quoteFlowchartLabels('flowchart LR\n  E[say "hi"] --> F');
    expect(quoted).toContain('E["say #quot;hi#quot;"]');
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("quotes round and curly node labels too", () => {
    expect(quoteFlowchartLabels("flowchart LR\n  R(Round label) --> S{Decide now}")).toBe('flowchart LR\n  R("Round label") --> S{"Decide now"}');
  });

  it("leaves doubled shapes, already quoted labels and edge labels alone", () => {
    const source = 'flowchart LR\n  M[[sub]] --> N["kept (as is)"]\n  N -->|a (b) c| P';
    expect(quoteFlowchartLabels(source)).toBe(source);
  });
});

describe("digit-leading ids (BUG-024)", () => {
  it("renames 1abc to n1abc on every use, and the diagram still parses", async () => {
    const quoted = quoteFlowchartLabels("flowchart LR\n  1abc --> D\n  D --> 1abc");
    expect(quoted).toBe("flowchart LR\n  n1abc --> D\n  D --> n1abc");
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("gives a renamed id a counter when the diagram already uses the target name", async () => {
    const quoted = quoteFlowchartLabels("flowchart LR\n  1abc --> n1abc\n  n1abc --> X");
    expect(quoted).toBe("flowchart LR\n  n1abc_2 --> n1abc\n  n1abc --> X");
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });

  it("renames the id in a style line too, so the style still applies", () => {
    const quoted = quoteFlowchartLabels("flowchart LR\n  1abc --> D\n  style 1abc fill:#fff");
    expect(quoted).toContain("style n1abc fill:#fff");
  });

  it("leaves a plain id and a number inside a style value alone", () => {
    const source = "flowchart LR\n  Alpha --> Beta\n  style Alpha stroke-width:2px";
    expect(quoteFlowchartLabels(source)).toBe(source);
  });
});

describe("loop output", () => {
  it("a diagram the plan renderer wrote still parses with the real parser", async () => {
    const source = fs.readFileSync(path.join(here, "../fixtures/loop-architecture-overview.mmd"), "utf8");
    expect((await verifyMermaidSyntax(source)).ok).toBe(true);
    const quoted = quoteFlowchartLabels(source);
    expect(quoted).toBe(source);
    expect((await verifyMermaidSyntax(quoted)).ok).toBe(true);
  });
});

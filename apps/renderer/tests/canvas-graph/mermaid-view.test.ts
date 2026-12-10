import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MermaidApi } from "../../src/canvas/MermaidView.js";

type RuntimeGlobal = { __efMermaid?: { mermaid: MermaidApi } };

function fakeApi(render: MermaidApi["render"] = async (id, text) => ({ svg: `<svg id="${id}"><text>${text}</text></svg>` })) {
  return { initialize: vi.fn(), render: vi.fn(render) } as unknown as MermaidApi & {
    initialize: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
  };
}

describe("renderMermaidSvg", () => {
  it("initialises once with the strict security level and returns the sanitised SVG", async () => {
    const { renderMermaidSvg } = await import("../../src/canvas/MermaidView.js");
    const api = fakeApi();
    const sanitize = vi.fn((svg: string) => `clean:${svg}`);
    const out = await renderMermaidSvg(api, "node-1", "graph TD; A-->B", sanitize);
    await renderMermaidSvg(api, "node-1", "graph TD; A-->B", sanitize);
    expect(api.initialize).toHaveBeenCalledTimes(1);
    expect(api.initialize.mock.calls[0]?.[0]).toMatchObject({ securityLevel: "strict", startOnLoad: false });
    expect(out.startsWith("clean:<svg")).toBe(true);
    expect(sanitize).toHaveBeenCalledTimes(2);
  });

  it("gives every render call its own id, so mermaid never reuses an element id", async () => {
    const { renderMermaidSvg } = await import("../../src/canvas/MermaidView.js");
    const api = fakeApi();
    await renderMermaidSvg(api, "node-1", "graph TD; A-->B", (s) => s);
    await renderMermaidSvg(api, "node-1", "graph TD; A-->B", (s) => s);
    const [first, second] = api.render.mock.calls.map((call) => call[0] as string);
    expect(first).toMatch(/^m-node-1-\d+$/);
    expect(second).not.toBe(first);
  });

  it("rejects when mermaid cannot parse the source, so the view can show the source", async () => {
    const { renderMermaidSvg } = await import("../../src/canvas/MermaidView.js");
    const api = fakeApi(async () => {
      throw new Error("Parse error on line 1");
    });
    await expect(renderMermaidSvg(api, "bad", "not a diagram", (s) => s)).rejects.toThrow("Parse error");
  });
});

describe("MermaidFallback", () => {
  it("shows the Mermaid source in a pre block with a short note", async () => {
    const { MermaidFallback } = await import("../../src/canvas/MermaidView.js");
    const html = renderToStaticMarkup(createElement(MermaidFallback, { source: "graph TD; A-->B" }));
    expect(html).toContain("<pre");
    expect(html).toContain("graph TD; A--&gt;B");
    expect(html).toContain("could not be drawn");
  });
});

describe("loadMermaidRuntime", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    delete (globalThis as RuntimeGlobal).__efMermaid;
    vi.unstubAllGlobals();
  });

  it("resolves mermaid-runtime.js beside app.js, or beside the page when app.js is unknown", async () => {
    const { resolveMermaidRuntimeUrl } = await import("../../src/canvas/MermaidView.js");
    expect(resolveMermaidRuntimeUrl("https://app.local/dist/app/app.js", "https://app.local/index.html")).toBe(
      "https://app.local/dist/app/mermaid-runtime.js",
    );
    expect(resolveMermaidRuntimeUrl("", "https://app.local/x/index.html")).toBe(
      "https://app.local/x/mermaid-runtime.js",
    );
  });

  it("uses an already registered runtime without injecting a second script, and memoises the promise", async () => {
    const api = fakeApi();
    (globalThis as RuntimeGlobal).__efMermaid = { mermaid: api };
    const appended: unknown[] = [];
    vi.stubGlobal("document", {
      baseURI: "https://app.local/index.html",
      createElement: () => ({}),
      head: { appendChild: (node: unknown) => appended.push(node) },
    });
    const { loadMermaidRuntime } = await import("../../src/canvas/MermaidView.js");
    const first = loadMermaidRuntime();
    expect(loadMermaidRuntime()).toBe(first);
    await expect(first).resolves.toBe(api);
    expect(appended).toHaveLength(0);
  });

  it("injects the runtime once and resolves when it registers", async () => {
    const api = fakeApi();
    const appended: Record<string, unknown>[] = [];
    vi.stubGlobal("document", {
      baseURI: "https://app.local/index.html",
      createElement: () => ({}),
      head: { appendChild: (node: Record<string, unknown>) => appended.push(node) },
    });
    const { loadMermaidRuntime } = await import("../../src/canvas/MermaidView.js");
    const promise = loadMermaidRuntime("https://app.local/dist/app/mermaid-runtime.js");
    loadMermaidRuntime("https://app.local/dist/app/mermaid-runtime.js");
    expect(appended).toHaveLength(1);
    expect(appended[0]?.src).toBe("https://app.local/dist/app/mermaid-runtime.js");
    (globalThis as RuntimeGlobal).__efMermaid = { mermaid: api };
    (appended[0]?.onload as () => void)();
    await expect(promise).resolves.toBe(api);
  });

  it("rejects when the script cannot be loaded (CSP or a missing path), and keeps that failure for the page", async () => {
    const appended: Record<string, unknown>[] = [];
    vi.stubGlobal("document", {
      baseURI: "https://app.local/index.html",
      createElement: () => ({}),
      head: { appendChild: (node: Record<string, unknown>) => appended.push(node) },
    });
    const { loadMermaidRuntime } = await import("../../src/canvas/MermaidView.js");
    const promise = loadMermaidRuntime("https://app.local/missing/mermaid-runtime.js");
    (appended[0]?.onerror as () => void)();
    await expect(promise).rejects.toThrow("could not be loaded");
    expect(loadMermaidRuntime()).toBe(promise);
    expect(appended).toHaveLength(1);
  });
});

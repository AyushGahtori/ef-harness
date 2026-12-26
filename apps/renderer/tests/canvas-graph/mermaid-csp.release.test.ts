// E5: the real dist/app/mermaid-runtime.js, served with the shell's exact CSP, must draw a flowchart and a
// stateDiagram-v2 through the MermaidView code path with no securitypolicyviolation.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPage, type TestPage } from "@ef-harness/test-kit";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "../..");
const RUNTIME = path.join(rendererRoot, "dist", "app", "mermaid-runtime.js");
const HARNESS_ENTRY = path.join(here, "mermaid-csp-harness.ts");
const ORIGIN = "http://ef-harness.localhost";

// Copied from scripts/bundle-app.mjs (SHELL_META_CSP). The shell serves it as a meta tag and as a response header.
const SHELL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; form-action 'none'";

const PROCESS_SHIM =
  'var process = globalThis.process || { env: { NODE_ENV: "production" }, platform: "browser", uptime: function () { return 0; }, cwd: function () { return "/"; }, versions: {}, nextTick: function (fn) { Promise.resolve().then(fn); } };';

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SHELL_CSP}" />
<title>mermaid csp</title></head>
<body><div id="app"></div><script src="./harness.js"></script></body></html>`;

let test: TestPage;
let harnessJs: string;
let runtimeJs: string;

beforeAll(async () => {
  if (!existsSync(RUNTIME)) {
    throw new Error(`missing ${RUNTIME}: run "node apps/renderer/scripts/bundle-app.mjs" first`);
  }
  runtimeJs = readFileSync(RUNTIME, "utf8");
  const built = await esbuild.build({
    absWorkingDir: rendererRoot,
    entryPoints: [HARNESS_ENTRY],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    write: false,
    legalComments: "none",
    define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: PROCESS_SHIM },
  });
  harnessJs = built.outputFiles[0]?.text ?? "";
  test = await newPage();
  await test.page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      w.__csp.push(`${event.violatedDirective} blocked=${event.blockedURI} at ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  await test.page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/index.html" || url.pathname === "/") {
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: { "Content-Security-Policy": SHELL_CSP },
        body: PAGE,
      });
    }
    if (url.pathname === "/harness.js") {
      return route.fulfill({ status: 200, contentType: "text/javascript", body: harnessJs });
    }
    if (url.pathname === "/probe.js") {
      // A same-origin script that calls eval. page.evaluate runs outside the page CSP, so the control needs this.
      return route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: 'try { (0, new Function("return 1"))(); } catch (e) { /* blocked */ }',
      });
    }
    if (url.pathname === "/mermaid-runtime.js") {
      return route.fulfill({ status: 200, contentType: "text/javascript", body: runtimeJs });
    }
    return route.fulfill({ status: 404, body: "not found" });
  });
  await test.page.goto(`${ORIGIN}/index.html`);
  await test.page.waitForFunction(() => typeof (globalThis as { __efDraw?: unknown }).__efDraw === "function");
}, 120_000);

afterAll(async () => {
  await test?.close();
});

async function drawAndMount(id: string, source: string) {
  const svg = await test.page.evaluate(
    ([i, s]) => (globalThis as unknown as { __efDraw: (id: string, source: string) => Promise<string> }).__efDraw(i, s),
    [id, source] as const,
  );
  return test.page.evaluate((markup) => {
    const host = document.createElement("div");
    host.innerHTML = markup;
    document.getElementById("app")?.appendChild(host);
    host.querySelectorAll("style").forEach((style) => style.remove());
    return {
      svgCount: host.querySelectorAll("svg").length,
      nodeCount: host.querySelectorAll("g.node, g.statediagram-state").length,
      text: host.textContent ?? "",
    };
  }, svg);
}

describe("mermaid-runtime.js under the shell CSP (E5)", () => {
  it("control: the shell CSP is enforced on this page, so a blocked eval is reported", async () => {
    await test.page.addScriptTag({ url: `${ORIGIN}/probe.js` });
    await test.page.waitForTimeout(50);
    const violations = await test.page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    expect(violations.some((v) => v.startsWith("script-src"))).toBe(true);
    await test.page.evaluate(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
    });
  });

  it("draws a flowchart with nodes and reports no CSP violation", async () => {
    const drawn = await drawAndMount("flow", "flowchart TD\n  Start --> Stop");
    expect(drawn.svgCount).toBeGreaterThan(0);
    expect(drawn.nodeCount).toBeGreaterThanOrEqual(2);
    expect(drawn.text).toContain("Start");
    const violations = await test.page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    expect(violations).toEqual([]);
  }, 60_000);

  it("draws a stateDiagram-v2 with states and reports no CSP violation", async () => {
    const drawn = await drawAndMount("state", "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy\n  Busy --> [*]");
    expect(drawn.svgCount).toBeGreaterThan(0);
    expect(drawn.nodeCount).toBeGreaterThanOrEqual(2);
    expect(drawn.text).toContain("Idle");
    const violations = await test.page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    expect(violations).toEqual([]);
  }, 60_000);
});

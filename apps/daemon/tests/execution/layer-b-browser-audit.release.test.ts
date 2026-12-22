// covers: AREA-AUDIT — the final audit opens the built app in a real browser and fails a build a person would see broken
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import type { FinalAuditStore } from "@ef-harness/integrator";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { runLayerBAudit } from "../../src/execution/build-coordinator-final-audit.js";

const page = (body: string): string => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body>${body}</body></html>`;

/** An app made of fixed pages; a path not listed answers 404. */
function app(pages: Readonly<Record<string, string | { readonly status: number; readonly body: string }>>): string {
  const dir = tempDir("ef-layer-b-app");
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"a","private":true,"scripts":{"dev":"node server.js"}}');
  fs.writeFileSync(
    path.join(dir, "server.js"),
    `const http = require("node:http");
const pages = ${JSON.stringify(pages)};
http.createServer((req, res) => {
  const found = pages[req.url.split("?")[0]];
  const status = found === undefined ? 404 : typeof found === "string" ? 200 : found.status;
  res.writeHead(status, { "content-type": "text/html" });
  res.end(found === undefined ? "not found" : typeof found === "string" ? found : found.body);
}).listen(Number(process.env.PORT), "127.0.0.1", () => console.log("ready"));
`,
  );
  return dir;
}

async function audit(checkoutPath: string, checks: readonly { entryPoint: string; assertion?: string }[] = [], routes?: string[]) {
  const store = { saveCheck: () => undefined } as unknown as FinalAuditStore;
  return runLayerBAudit(
    {} as BuildCoordinator,
    store,
    "run-1",
    "web_saas",
    routes === undefined ? {} : { finalAuditPorts: { routes: routes.map((route) => ({ path: route })) } },
    { checkoutPath, dataDir: tempDir("ef-layer-b-data"), checks },
  );
}

const codes = (result: Awaited<ReturnType<typeof audit>>): string => result.findings.map((finding) => `${finding.severity} ${finding.detail}`).join("\n");

describe("final audit, browser layer", () => {
  it("a clean app with two pages passes, and each page is photographed at both widths", async () => {
    const dir = app({
      "/": page('<h1>Reading list</h1><a href="/books">Books</a>'),
      "/books": page('<h1>Books</h1><label for="t">Title</label><input id="t"><button>Add book</button>'),
    });

    const result = await audit(dir, [{ entryPoint: "/books role=button[name=Add book]", assertion: "expect(screen.getByLabelText('Title')).toBeVisible()" }]);

    expect(codes(result)).toBe("");
    expect(result.summary).toMatchObject({ ran: true, skipped: false, routesChecked: 2 });
    expect(result.summary.screenshots).toHaveLength(4);
    for (const shot of result.summary.screenshots!) {
      expect(shot.ok).toBe(true);
      expect(fs.readFileSync(shot.path).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
  }, 120_000);

  it("a page whose script throws fails the build", async () => {
    const result = await audit(app({ "/": page("<h1>Hi</h1><script>missingThing();</script>") }));
    expect(codes(result)).toMatch(/high .*ReferenceError.*missingThing/s);
    expect(result.summary.screenshots!.some((shot) => !shot.ok)).toBe(true);
  }, 120_000);

  it("a server error and a broken image fail the build", async () => {
    const result = await audit(
      app({ "/": page('<h1>Hi</h1><img src="/missing.png" alt="logo">'), "/books": { status: 500, body: page("<h1>Server error</h1>") } }),
      [],
      ["/", "/books"],
    );
    expect(codes(result)).toMatch(/high .*\/books.*HTTP 500/);
    expect(codes(result)).toMatch(/broken image \/missing\.png/);
  }, 120_000);

  it("a page wider than a phone screen is flagged, and a planned element that is not there fails", async () => {
    const result = await audit(app({ "/": page('<h1>Hi</h1><div style="width:900px">wide</div>') }), [{ entryPoint: "/ role=button[name=Add book]" }]);
    expect(codes(result)).toMatch(/medium .*@ 375px horizontal scroll overflow/);
    expect(codes(result)).toMatch(/high .*button named "Add book"/);
  }, 120_000);

  it("a project with nothing to run and no screens planned is reported as not checked", async () => {
    const dir = tempDir("ef-layer-b-library");
    fs.writeFileSync(path.join(dir, "package.json"), '{"name":"lib","private":true}');
    const result = await audit(dir);
    expect(result.summary).toMatchObject({ ran: false, skipped: true });
    expect(result.summary.reason).toContain("nothing that can be run");
    expect(result.findings).toEqual([]);
  });

  it("an app that does not start fails the build instead of being skipped", async () => {
    const dir = tempDir("ef-layer-b-broken");
    fs.writeFileSync(path.join(dir, "package.json"), '{"name":"a","private":true,"scripts":{"dev":"node nothing.js"}}');
    const result = await audit(dir);
    expect(result.summary).toMatchObject({ ran: true, skipped: false });
    expect(codes(result)).toMatch(/high .*did not start/);
  }, 120_000);
});

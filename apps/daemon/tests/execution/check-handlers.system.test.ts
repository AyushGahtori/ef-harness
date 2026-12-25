// covers: AREA-EXEC — a check of a route handler gets a real Request with its cookie, body and params
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { buildDriverSource } from "../../src/execution/acceptance-checks.js";

let app = "";
beforeEach(() => {
  app = tempDir("ef-check-handlers");
  fs.writeFileSync(
    path.join(app, "route.ts"),
    `export async function GET(request: Request): Promise<Response> {
  if (!(request instanceof Request) || request.method !== "GET") throw new TypeError("no request");
  return request.headers.get("cookie") === "session=1" ? Response.json({ ok: true }) : Response.json({ ok: false }, { status: 401 });
}
export async function PATCH(request: Request, context: { params: { orderId: string } }): Promise<Response> {
  return Response.json({ id: context.params.orderId, sent: await request.json() });
}
`,
  );
});

function run(exportName: string, input: string, expected: unknown): { status: string; message?: string } {
  const source = buildDriverSource(
    { checkId: "c", checkVersion: 1, requirementId: "r", visibility: "visible", kind: "unit", surface: "unit", entryPoint: "route.ts", exportName, input, expected, assertion: "eq" } as never,
    app,
  );
  const out = spawnSync(process.execPath, ["-e", source], { cwd: app, encoding: "utf8" });
  return JSON.parse(out.stdout.trim().split("\n").at(-1)!) as { status: string; message?: string };
}

describe("a check of a route handler", () => {
  it.each([
    ["no input", "GET", "", 401],
    ["a sentence", "GET", "GET with no cookie", 401],
    ["a cookie", "GET", '[{"cookie":"session=1"}]', 200],
    ["a body and params", "PATCH", '[{"params":{"orderId":"o1"},"body":{"status":"ready"}}]', { status: 200, body: { id: "o1", sent: { status: "ready" } } }],
  ])("with %s", (_what, method, input, expected) => {
    expect(run(method, input, expected)).toMatchObject({ status: "pass" });
  });

  it("still fails on another status", () => {
    expect(run("GET", "", 200).status).toBe("fail");
  });
});

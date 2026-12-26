// covers: AREA-UI — "Open my app" shows the running app: the EF page may frame a server on this computer, and only that
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPage, tempDir, type TestPage } from "@ef-harness/test-kit";

const built = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../dist/app/index.html");

let test: TestPage;
let server: http.Server;
let url: string;

beforeAll(async () => {
  if (!fs.existsSync(built)) throw new Error(`missing ${built}: run "node apps/renderer/scripts/bundle-app.mjs" first`);
  server = http.createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<h1>the person's app</h1>"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  test = await newPage();
}, 120_000);

afterAll(async () => {
  await test?.close();
  server?.close();
});

describe("the Preview frame under the built page's policy", () => {
  it("shows an app that runs on this computer", async () => {
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(fs.readFileSync(built, "utf8"))?.[1];
    expect(policy).toBeDefined();
    const page = path.join(tempDir("ef-preview-frame"), "index.html");
    fs.writeFileSync(page, `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy!}"><iframe src="${url}"></iframe>`);
    await test.page.goto(pathToFileURL(page).href);
    await expect.poll(() => test.page.frameLocator("iframe").locator("h1").textContent({ timeout: 500 }).catch(() => ""), { timeout: 15_000 }).toBe("the person's app");
    // Nothing on the internet may be framed.
    expect(/frame-src ([^;]*)/.exec(policy!)?.[1]?.split(" ")).toEqual(["http://127.0.0.1:*", "http://localhost:*"]);
  });
});

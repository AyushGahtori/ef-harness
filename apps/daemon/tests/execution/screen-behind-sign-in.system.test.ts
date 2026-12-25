// covers: AREA-AUDIT — a page behind a sign-in is not called broken because a signed-out visitor looked at it
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { problemsOnPage } from "../../src/execution/browser-check.js";
import { launchAuditBrowser, type AuditBrowser } from "../../src/execution/playwright-browser-port.js";

const html = (body: string): string => `<!doctype html><title>x</title><body>${body}</body>`;
const server = http.createServer((request, response) => {
  if (request.url === "/owner/products") {
    response.writeHead(302, { location: "/sign-in" }).end();
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end(html(request.url === "/sign-in" ? '<label>Password <input type="password"></label>' : "<h1>Shop</h1>"));
});
let browser: AuditBrowser;
let base = "";
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  browser = await launchAuditBrowser();
});
afterAll(async () => {
  await browser?.close();
  await new Promise((done) => server.close(done));
});

describe("a screen check on a page behind a sign-in", () => {
  const add = [{ by: "role", value: "button", name: "Add product" }] as const;
  const look = (route: string, answer: boolean, asked: boolean[] = []) =>
    problemsOnPage(browser, base, route, add, { behindSignIn: (elsewhere) => (asked.push(elsewhere), answer) });

  it("asks whether somebody uses the page signed in, and keeps the finding when nobody does", async () => {
    const asked: boolean[] = [];
    expect(await look("/owner/products", true, asked)).toEqual([]);
    expect(asked).toEqual([true]);
    expect(await look("/owner/products", false)).toEqual(['button named "Add product" is not on /owner/products']);
  }, 60_000);

  it("a page that asks for no password is judged as it is", async () => {
    const asked: boolean[] = [];
    expect(await look("/", true, asked)).toHaveLength(1);
    expect(asked).toEqual([]);
  }, 60_000);
});

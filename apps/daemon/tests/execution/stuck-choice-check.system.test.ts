// covers: AREA-AUDIT — a choice that cannot be made is named, a working one in any form is not
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stuckChoices } from "../../src/execution/stuck-choice-check.js";

const pair = (attribute: string, role: string): string =>
  `<div id="g"><button type="button" ${role} ${attribute}="true">One</button><button type="button" ${role} ${attribute}="false">Two</button></div>`;
const onClick = (code: string): string => `<script>for (const b of document.querySelectorAll("#g button")) b.addEventListener("click", () => { ${code} });</script>`;
const press = 'for (const o of document.querySelectorAll("#g button")) o.setAttribute("aria-pressed", String(o === b));';

const PAGES: Readonly<Record<string, string>> = {
  "/stuck": pair("aria-pressed", "") + onClick(""),
  "/stuck-tab": pair("aria-selected", 'role="tab"') + onClick(""),
  "/works": pair("aria-pressed", "") + onClick(press),
  "/late": pair("aria-pressed", "") + onClick(`setTimeout(() => { ${press} }, 900);`),
  "/class-only": pair("aria-pressed", "") + onClick('document.body.className = b.textContent;'),
  "/stored": pair("aria-pressed", "") + onClick('localStorage.setItem("v", b.textContent);'),
  "/asks": pair("aria-pressed", "") + onClick('void fetch("/stored");'),
  // Nothing is chosen, so these are not one choice between them.
  "/separate": '<div id="g"><button type="button" aria-pressed="false">Bold</button><button type="button" aria-pressed="false">Italic</button></div>',
};

let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><html lang="en"><body>${PAGES[request.url ?? ""] ?? ""}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe("stuck choices", () => {
  it("names a pressed button and a tab that cannot be chosen", async () => {
    const found = await stuckChoices(base, ["/stuck", "/stuck-tab"]);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('On /stuck, clicking "Two" does nothing');
  }, 60_000);

  it("says nothing about a choice that answers", async () => {
    expect(await stuckChoices(base, ["/works", "/late", "/class-only", "/stored", "/asks"])).toEqual([]);
  }, 60_000);

  it("leaves buttons alone that are not one choice", async () => {
    expect(await stuckChoices(base, ["/separate"])).toEqual([]);
  }, 60_000);
});

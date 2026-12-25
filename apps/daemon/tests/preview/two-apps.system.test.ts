// covers: AREA-PREVIEW — two new apps run at once, although both name the same port, and each preview shows its own app
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { lineForPort } from "../../src/preview/dev-process.js";
import { devTargetOf, ProjectDevServer } from "../../src/preview/project-dev-server.js";

const servers: ProjectDevServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.quitHarness()));
});

/** A stand-in for Vite's dev server: like Vite it takes the next port when its own is taken, unless told not to. */
const FAKE_VITE = `
const fs = require("node:fs");
const http = require("node:http");
const args = process.argv.slice(2);
let port = Number(args[args.indexOf("--port") + 1]);
const server = http.createServer((q, r) => r.end(fs.readFileSync("name.txt")));
server.on("error", () => { if (args.includes("--strictPort")) process.exit(1); server.listen(++port, "127.0.0.1"); });
server.on("listening", () => console.log("  Local:   http://127.0.0.1:" + port + "/"));
setTimeout(() => server.listen(port, "127.0.0.1"), Number(fs.readFileSync("delay.txt", "utf8")));
`;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function project(name: string, port: number, delayMs: number): string {
  const root = path.join(tempDir("ef-two-apps"), name);
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("package.json", JSON.stringify({ name, private: true, scripts: { dev: `vite --host 127.0.0.1 --port ${port}` } }));
  write("package-lock.json", "{}");
  write(".ef/project.yaml", `packageManager: npm\ndev: npm run dev\nport: ${port}\n`);
  write("name.txt", name);
  write("delay.txt", String(delayMs));
  write("node_modules/vite/package.json", JSON.stringify({ name: "vite", version: "1.0.0", bin: { vite: "../.bin/fake-vite.cjs" } }));
  write("node_modules/.bin/fake-vite.cjs", FAKE_VITE);
  write("node_modules/.bin/vite", '#!/bin/sh\nexec node "$(dirname "$0")/fake-vite.cjs" "$@"\n');
  write("node_modules/.bin/vite.cmd", '@node "%~dp0fake-vite.cjs" %*\r\n');
  fs.chmodSync(path.join(root, "node_modules/.bin/vite"), 0o755);
  return root;
}

async function preview(root: string): Promise<ProjectDevServer> {
  const target = await devTargetOf(root, tempDir("ef-two-apps-data"));
  const server = new ProjectDevServer(target!, tempDir("ef-two-apps-state"));
  servers.push(server);
  return server;
}

describe("two apps previewed at once", () => {
  it("each show their own app", async () => {
    const port = await freePort();
    // The first one is slow to start: the second one is already listening when EF first asks after it.
    const slow = await preview(project("bakery", port, 2500));
    const fast = await preview(project("salon", port, 0));
    // Two clicks, one after the other, while the first app is still starting.
    const first = slow.openPreview();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const [one, two] = await Promise.all([first, fast.openPreview()]);
    expect([one.state, two.state]).toEqual(["running", "running"]);
    expect(one.url).not.toBe(two.url);
    expect(await (await fetch(one.url!)).text()).toBe("bakery");
    expect(await (await fetch(two.url!)).text()).toBe("salon");
  }, 30_000);
});

describe("the line that starts a dev server", () => {
  it("names the port EF picked for Vite and Next, and leaves any other line alone", () => {
    const scripts = { dev: "vite --host 127.0.0.1 --port 3000", start: "next start -p 3000", other: "node server.js", two: "vite build && vite" };
    expect(lineForPort("pnpm run dev", scripts, 4100)).toBe("pnpm exec vite --host 127.0.0.1 --port 4100 --strictPort");
    expect(lineForPort("pnpm run start", scripts, 4100)).toBe("pnpm exec next start --port 4100");
    expect(lineForPort("pnpm run other", scripts, 4100)).toBe("pnpm run other");
    expect(lineForPort("pnpm run two", scripts, 4100)).toBe("pnpm run two");
  });
});

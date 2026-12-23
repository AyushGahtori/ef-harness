// covers: AREA-AUDIT — journey-check enforces runtime browser errors/blank pages, keeps request cookies, probes empty inputs, and verifies CLI binaries
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { runJourneys } from "../../src/execution/journey-check.js";
import type { AuditBrowser } from "../../src/execution/playwright-browser-port.js";

function makeTempProject(files: Readonly<Record<string, string>>): { checkout: string; stateDir: string } {
  const checkout = tempDir("ef-journey-imp");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(checkout, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return { checkout, stateDir: tempDir("ef-journey-state") };
}

describe("journey-check runtime error, cookie, empty-input and CLI verification", () => {
  it("fails a browser journey when pageerror or console.error fires even though expectText passes", async () => {
    const fakeBrowser: AuditBrowser = {
      async newContext() {
        return {
          async newPage() {
            const listeners: Record<string, ((arg: unknown) => void)[]> = {};
            return {
              on(event: string, fn: (arg: unknown) => void) {
                (listeners[event] ??= []).push(fn);
              },
              async goto() {
                for (const fn of listeners.pageerror ?? []) fn(new TypeError("boom in background"));
                return { status: () => 200 };
              },
              async waitForLoadState() {
                return undefined;
              },
              async evaluate<T>() {
                return false as unknown as T;
              },
              getByText() {
                return {
                  first: () => ({
                    waitFor: async () => undefined,
                  }),
                };
              },
            } as never;
          },
          async close() {
            return undefined;
          },
        };
      },
      async close() {
        return undefined;
      },
    };

    const results = await runJourneys({
      journeys: [
        {
          featureId: "F-Err",
          title: "Page with uncaught error",
          steps: [
            { do: "goto", path: "/" },
            { do: "expectText", text: "Hello" },
          ],
        },
      ],
      checkoutPath: tempDir("ef-journey-noop"),
      stateDir: tempDir("ef-journey-noop-state"),
      ports: {
        boot: {
          async boot() {
            return { baseUrl: "http://127.0.0.1:45555", pid: process.pid, alive: () => true, stop: async () => undefined };
          },
        },
        launch: async () => fakeBrowser,
      },
    });

    expect(results[0]?.status).toBe("failed");
    expect(results[0]?.detail).toMatch(/boom in background/i);
  });

  it("retains Set-Cookie across request steps in an HTTP journey", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/login" && req.method === "POST") {
        res.writeHead(200, { "set-cookie": "sid=secret123; HttpOnly; Path=/", "content-type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/api/me") {
        const authed = (req.headers.cookie ?? "").includes("sid=secret123");
        res.writeHead(authed ? 200 : 401, { "content-type": "application/json" });
        res.end(authed ? '{"email":"a@b.com"}' : '{"error":"no"}');
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const results = await runJourneys({
        journeys: [
          {
            featureId: "F-Auth",
            title: "Authenticated session",
            steps: [
              { do: "request", method: "POST", path: "/api/login", body: "{}" },
              { do: "expectStatus", status: 200 },
              { do: "request", method: "GET", path: "/api/me" },
              { do: "expectStatus", status: 200 },
              { do: "expectBody", contains: "a@b.com" },
            ],
          },
        ],
        checkoutPath: tempDir("ef-journey-cookie"),
        stateDir: tempDir("ef-journey-cookie-state"),
        ports: {
          boot: {
            async boot() {
              return { baseUrl, pid: process.pid, alive: () => true, stop: async () => undefined };
            },
          },
        },
      });
      expect(results[0]?.status).toBe("passed");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("catches an API POST endpoint that crashes with TypeError on empty JSON body", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/submit" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          try {
            const body = JSON.parse(raw || "{}");
            const name = body.fullName.trim();
            res.writeHead(201, { "content-type": "application/json" });
            res.end(JSON.stringify({ name }));
          } catch (err) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          }
        });
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const { checkout, stateDir } = makeTempProject({
      "src/app.mjs": 'import express from "express";\nconst app = express();\napp.post("/api/submit", () => {});\n',
    });
    try {
      const results = await runJourneys({
        journeys: [
          {
            featureId: "F-Submit",
            title: "Submit form",
            steps: [
              { do: "request", method: "POST", path: "/api/submit", body: '{"fullName":"Ada"}' },
              { do: "expectStatus", status: 201 },
            ],
          },
        ],
        checkoutPath: checkout,
        stateDir,
        ports: {
          boot: {
            async boot() {
              return { baseUrl, pid: process.pid, alive: () => true, stop: async () => undefined };
            },
          },
        },
      });
      expect(results.some((r) => r.status === "failed" && /Cannot read properties|empty/i.test(r.detail))).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("verifies CLI binaries and fails when a CLI exits 0 on missing input file", async () => {
    const brokenCli = makeTempProject({
      "package.json": JSON.stringify({ name: "bad-cli", type: "module", bin: { "bad-cli": "./bin/cli.mjs" } }),
      "bin/cli.mjs": [
        'import fs from "node:fs";',
        "const args = process.argv.slice(2);",
        'if (args.includes("--help")) { console.log("Usage: bad-cli --file <path>"); process.exit(0); }',
        'const idx = args.indexOf("--file");',
        "if (idx >= 0 && !fs.existsSync(args[idx + 1])) { console.error('File not found'); process.exit(0); }",
        "process.exit(1);",
      ].join("\n"),
    });
    const goodCli = makeTempProject({
      "package.json": JSON.stringify({ name: "good-cli", type: "module", bin: { "good-cli": "./bin/cli.mjs" } }),
      "bin/cli.mjs": [
        'import fs from "node:fs";',
        "const args = process.argv.slice(2);",
        'if (args.includes("--help")) { console.log("Usage: good-cli --file <path>"); process.exit(0); }',
        'const idx = args.indexOf("--file");',
        "if (idx >= 0 && !fs.existsSync(args[idx + 1])) { console.error('File not found'); process.exit(1); }",
        "process.exit(1);",
      ].join("\n"),
    });

    const badResults = await runJourneys({
      journeys: [{ featureId: "F-Cli", title: "CLI tool", steps: [] }],
      checkoutPath: brokenCli.checkout,
      stateDir: brokenCli.stateDir,
    });
    const goodResults = await runJourneys({
      journeys: [{ featureId: "F-Cli", title: "CLI tool", steps: [] }],
      checkoutPath: goodCli.checkout,
      stateDir: goodCli.stateDir,
    });

    expect(badResults.some((r) => r.status === "failed" && /exit.*0|missing/i.test(r.detail))).toBe(true);
    expect(goodResults.some((r) => r.status === "failed")).toBe(false);
  });

  it("does not fail ordinary command-line tools", async () => {
    const tools: Readonly<Record<string, string>> = {
      // takes whatever it is given as a name
      greet: 'const [name] = process.argv.slice(2);\nif (!name) { console.log("Usage: greet <name>"); process.exit(1); }\nconsole.log(`Hello ${name}`);',
      // prints usage and leaves with 1 for anything it does not know, --help included
      usage: 'console.error("Usage: tool <command>"); process.exit(1);',
      // --file is where it keeps its data, so a missing one is created
      todo: 'import fs from "node:fs";\nconst args = process.argv.slice(2);\nif (args.includes("--help")) { console.log("Usage: todo --file <path>"); process.exit(0); }\nconst at = args.indexOf("--file");\nif (at >= 0) fs.writeFileSync(args[at + 1], "[]");',
    };
    for (const [name, code] of Object.entries(tools)) {
      const made = makeTempProject({ "package.json": JSON.stringify({ name, type: "module", bin: { [name]: "./cli.mjs" } }), "cli.mjs": code });
      const results = await runJourneys({ journeys: [{ featureId: "F-Cli", title: "CLI tool", steps: [] }], checkoutPath: made.checkout, stateDir: made.stateDir });
      expect(results, name).toEqual([{ featureId: "F-Cli", title: "CLI tool", status: "not_tested", detail: "no journey was planned for it" }]);
    }
  });

  it("does not fail a journey because the app logged a refusal it then shows", async () => {
    const browser: AuditBrowser = {
      async newContext() {
        return {
          async newPage() {
            const listeners: ((message: unknown) => void)[] = [];
            return {
              on(event: string, fn: (message: unknown) => void) {
                if (event === "console") listeners.push(fn);
              },
              async goto() {
                for (const fn of listeners) fn({ type: () => "error", text: () => "Error: Wrong email or password" });
                return { status: () => 200 };
              },
              async waitForLoadState() {
                return undefined;
              },
              getByText: () => ({ first: () => ({ waitFor: async () => undefined }) }),
            } as never;
          },
          async close() {},
        };
      },
      async close() {},
    };
    const results = await runJourneys({
      journeys: [{ featureId: "F", title: "Sign in", steps: [{ do: "goto", path: "/" }, { do: "expectText", text: "Wrong" }] }],
      checkoutPath: tempDir("ef-journey-log"),
      stateDir: tempDir("ef-journey-log-state"),
      ports: { boot: { boot: async () => ({ baseUrl: "http://127.0.0.1:45556", pid: process.pid, alive: () => true, stop: async () => undefined }) }, launch: async () => browser },
    });
    expect(results[0]).toMatchObject({ status: "passed" });
  });
});

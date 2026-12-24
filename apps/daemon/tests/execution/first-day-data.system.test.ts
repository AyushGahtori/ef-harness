// covers: every journey starts on the app's first day, whatever an earlier one saved
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { createProjectAppBootPort } from "../../src/execution/app-boot-port.js";
import { firstDayData } from "../../src/execution/first-day-data.js";
import { runJourneys } from "../../src/execution/journey-check.js";

const SERVER = `import fs from "node:fs";
import http from "node:http";
const file = "data/list.json";
fs.mkdirSync("data", { recursive: true });
const read = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "nothing yet");
http.createServer((req, res) => {
  if (req.method === "POST") { fs.writeFileSync(file, "saved"); res.statusCode = 201; }
  res.end(read());
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

it("shows the second journey an empty list, and keeps no saved file", async () => {
  const checkout = tempDir("ef-first-day");
  fs.writeFileSync(path.join(checkout, "server.mjs"), SERVER);
  fs.writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "a", type: "module", scripts: { dev: "node server.mjs" } }));
  const steps = [
    { do: "request", method: "GET", path: "/api/list" },
    { do: "expectBody", contains: "nothing yet" },
    { do: "request", method: "POST", path: "/api/list" },
    { do: "expectStatus", status: 201 },
  ] as const;
  const results = await runJourneys({
    journeys: ["F-a", "F-b"].map((featureId) => ({ featureId, title: featureId, steps })),
    checkoutPath: checkout,
    stateDir: tempDir("ef-first-day-jobs"),
  });
  expect(results.map((row) => `${row.featureId} ${row.status} ${row.detail}`)).toEqual(["F-a passed ", "F-b passed "]);
});

it("puts back what was there and leaves packages and build output alone", () => {
  const root = tempDir("ef-first-day-files");
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("data/seed.db", "seed");
  const day = firstDayData(root);
  write("data/seed.db", "changed");
  write("data/new.db", "new");
  write("dist/app.js", "built");
  day.restore();
  expect(fs.readFileSync(path.join(root, "data/seed.db"), "utf8")).toBe("seed");
  expect(fs.existsSync(path.join(root, "data/new.db"))).toBe(false);
  expect(fs.existsSync(path.join(root, "dist/app.js"))).toBe(true);
});

it("starts the app on another port when its own was just taken", async () => {
  const checkout = tempDir("ef-port-race");
  // The first start finds the port taken, as when another program was a moment faster.
  fs.writeFileSync(
    path.join(checkout, "server.mjs"),
    `import { existsSync, writeFileSync } from "node:fs";\nif (!existsSync("tried")) { writeFileSync("tried", ""); console.error("Error: listen EADDRINUSE: address already in use"); process.exit(1); }\n${SERVER}`,
  );
  fs.writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "a", type: "module", scripts: { dev: "node server.mjs" } }));
  const app = await createProjectAppBootPort({ worktreePath: checkout, stateDir: tempDir("ef-port-race-jobs"), stabilityMs: 0 }).boot();
  try {
    expect((await fetch(app.baseUrl!)).status).toBe(200);
  } finally {
    await app.stop();
  }
});

// covers: AREA-PLAN — the first password of a hosted app is chosen with the code the server prints, checked in one place
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { filesForTask } from "../../src/phase0/foundation-files.js";

const DRIVE = `import http from "node:http";
import { handleApi } from "./src/server.ts";
import { isSetupCode, setupCode } from "./src/http/router.ts";

const server = http.createServer((request, response) => void handleApi(request, response));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
await fetch("http://127.0.0.1:" + server.address().port + "/api/x");
await fetch("http://127.0.0.1:" + server.address().port + "/api/x");
server.close();
process.stdout.write(JSON.stringify({ right: isSetupCode(" " + setupCode().toUpperCase() + " "), wrong: isSetupCode("0000000000"), empty: isSetupCode("") }) + "\\n" + setupCode() + "\\n");
`;

describe("the starter's setup code", () => {
  it("is printed once when the server first answers, and only it passes", () => {
    const root = tempDir("ef-setup");
    for (const [file, source] of Object.entries(filesForTask("P0.1", "web_saas", "Node, SQLite"))) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), source);
    }
    fs.writeFileSync(path.join(root, "drive.mjs"), DRIVE);
    const run = spawnSync(process.execPath, ["--experimental-strip-types", "drive.mjs"], { cwd: root, encoding: "utf8" });
    const lines = run.stdout.trim().split("\n");
    const code = lines.at(-1)!;
    expect(lines.filter((line) => line.startsWith("Setup code") && line.includes(code)), run.stderr).toHaveLength(1);
    expect(JSON.parse(lines.at(-2)!)).toEqual({ right: true, wrong: false, empty: false });
  });
});

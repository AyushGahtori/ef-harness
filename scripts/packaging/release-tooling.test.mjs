// covers: launch blockers B2 and B16 — a release takes only pinned, hash-checked tools, and ships a licence for each package
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fetchReleaseTools } from "./fetch-release-tools.mjs";
import { buildNotices } from "./third-party-notices.mjs";

const roots = [];
afterAll(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-release-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

const bytes = Buffer.from("archive");
const pin = (sha256) => ({ tools: [{ name: "git", url: "https://example.invalid/git.zip", stripComponents: 0, sha256 }] });

describe("fetching the shipped tools", () => {
  it("downloads nothing while a hash is unfilled", async () => {
    const asked = [];
    await expect(fetchReleaseTools(folder(), pin("OWNER_MUST_FILL"), { download: async (url) => asked.push(url) })).rejects.toThrow(/No SHA-256 for git/);
    expect(asked).toEqual([]);
  });

  it("unpacks only a file whose hash is the pinned one", async () => {
    const unpacked = [];
    const ports = { download: async () => bytes, unpack: (_archive, into) => unpacked.push(path.basename(into)) };
    await expect(fetchReleaseTools(folder(), pin("0".repeat(64)), ports)).rejects.toThrow(/SHA-256 is/);
    expect(unpacked).toEqual([]);
    await fetchReleaseTools(folder(), pin(crypto.createHash("sha256").update(bytes).digest("hex")), ports);
    expect(unpacked).toEqual(["git"]);
  });
});

describe("third-party notices", () => {
  const manifest = (name, extra = {}) => JSON.stringify({ name, version: "1.0.0", license: "MIT", ...extra });

  it("lists every staged and bundled package and names the ones with no licence text", () => {
    const tree = folder({
      "node_modules/@scope/a/package.json": manifest("@scope/a"),
      "node_modules/@scope/a/LICENSE": "text of a",
      "node_modules/@scope/a/node_modules/bare/package.json": manifest("bare"),
      "node_modules/mac-only/package.json": manifest("mac-only", { os: ["darwin"] }),
    });
    const project = folder({
      "package.json": manifest("app", { dependencies: { c: "1" } }),
      "node_modules/c/package.json": manifest("c"),
      "node_modules/c/COPYING": "text of c",
    });
    const result = buildNotices({ trees: [tree], projects: [project], overrides: folder() });
    expect(result.missing).toEqual(["bare 1.0.0"]);
    expect(result.text).toContain("text of a");
    expect(result.text).toContain("text of c");
    expect(result.text).not.toContain("mac-only");
    const filled = buildNotices({ trees: [tree], overrides: folder({ "bare.txt": "text of bare" }) });
    expect(filled.missing).toEqual([]);
  });

  // pnpm, which the installer ships, bundles these without their licence files, so a release build stopped here.
  it("has a licence text for each package the shipped pnpm carries without one", () => {
    const names = ["@npmcli/fs", "balanced-match", "cacache", "eastasianwidth", "err-code", "isexe", "jackspeak", "package-json-from-dist", "path-scurry", "ssri"];
    const tree = folder(Object.fromEntries(names.map((name) => [`node_modules/${name}/package.json`, manifest(name)])));
    expect(buildNotices({ trees: [tree] }).missing).toEqual([]);
  });
});

// covers: AREA-FORK — every patch applies to the pinned fork clone (HEAD anchors), a second apply is a no-op, the clone's patched tree verifies
// Release tier: needs the sibling fork clone (<repo>/../ef-harness-app) and real git. A missing clone is a failure, not a skip.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { applyForkPatches } from "./apply-patches.mjs";
import { PatchError } from "./engine.mjs";
import { FORK_PATCHES } from "./patches.mjs";
import { verifyForkPatches } from "./verify-patches.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// A worktree elsewhere has no sibling clone: EF_FORK_CLONE names it. The clone is only read.
const CLONE = process.env.EF_FORK_CLONE ?? path.resolve(here, "..", "..", "..", "ef-harness-app");
const cloneReady = fs.existsSync(path.join(CLONE, "packages", "desktop", "package.json"));
const scratchRoots = [];
afterAll(() => {
  for (const dir of scratchRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function requireClone() {
  if (!cloneReady) throw new Error(`fork clone missing at ${CLONE}; the release gate needs the sibling clone`);
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-kit-"));
  scratchRoots.push(dir);
  return dir;
}

/** Copies the committed (HEAD) version of every file the kit edits into a scratch root. */
function headCopyOfKitFiles() {
  requireClone();
  const root = scratch();
  const files = new Set(FORK_PATCHES.flatMap((p) => p.edits.filter((e) => !e.create).map((e) => e.file)));
  files.add("LICENSE"); // F8 reads the upstream MIT license from the fork root
  for (const file of files) {
    const body = execFileSync("git", ["-C", CLONE, "show", `HEAD:${file}`], { maxBuffer: 64 * 1024 * 1024 });
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  }
  return root;
}

describe("F19 model default refusal (HEAD anchors)", () => {
  it("refuses a configured default, keeps the no-config fallback, and a second apply is a no-op", () => {
    const root = headCopyOfKitFiles();
    applyForkPatches(root);
    const model = fs.readFileSync(path.join(root, "packages", "core", "src", "model.ts"), "utf8");
    expect(model.includes("if (value.data.defaultModel) {"), "the refusal is missing").toBe(true);
    expect(model.includes("value.available.find(supportsText)"), "the no-config fallback was removed").toBe(true);
    const resolver = fs.readFileSync(path.join(root, "packages", "core", "src", "model-resolver.ts"), "utf8");
    expect(resolver.includes("| ConfiguredModelUnavailableError"), "the resolver does not declare the refusal").toBe(true);
    const server = fs.readFileSync(path.join(root, "packages", "server", "src", "handlers", "model.ts"), "utf8");
    expect(server.includes('service: "model.configured" })'), "the server route does not tag the refusal with the model.configured code").toBe(true);
    const acp = fs.readFileSync(path.join(root, "packages", "cli", "src", "acp", "client.ts"), "utf8");
    expect(acp.includes('if (error instanceof ServiceUnavailableError && error.service === "model.configured")'), "the ACP client does not surface the refusal message").toBe(true);
    expect(acp.includes("if (error instanceof ServiceUnavailableError)"), "the ACP client surfaces every service failure, not only the model refusal").toBe(false);
    expect(applyForkPatches(root).changedFiles).toStrictEqual([]);
  });
});

describe("real clone (HEAD anchors)", () => {
  it("every anchor matches the committed v2.4.5 files, and a second apply is a no-op", () => {
    const root = headCopyOfKitFiles();
    const first = applyForkPatches(root);
    expect(first.ok).toBe(true);
    expect(first.changedFiles.length >= 20, `only ${first.changedFiles.length} files changed`).toBe(true);
    const second = applyForkPatches(root);
    expect(second.changedFiles).toStrictEqual([]);
    expect(verifyForkPatches(root, { runBrandingScan: false }).issues).toStrictEqual([]);
  });

  it("a moved upstream line fails loudly with the patch id and file, and writes nothing", () => {
    const root = headCopyOfKitFiles();
    const target = path.join(root, "packages", "util", "src", "global.ts");
    fs.writeFileSync(target, fs.readFileSync(target, "utf8").replace('const app = "opencode"', 'const app = "moved"'));
    const before = fs.readFileSync(path.join(root, "packages", "desktop", "electron-builder.config.ts"));
    let thrown;
    try {
      applyForkPatches(root);
    } catch (error) {
      thrown = error;
    }
    expect(thrown instanceof PatchError && thrown.patchId === "F1" && thrown.file === "packages/util/src/global.ts").toBe(true);
    expect(fs.readFileSync(path.join(root, "packages", "desktop", "electron-builder.config.ts"))).toStrictEqual(before);
  });

  it("the clone's patched working tree verifies", () => {
    requireClone();
    const marker = path.join(CLONE, ".ef-fork-patches.json");
    if (!fs.existsSync(marker)) throw new Error("clone not patched; run apply-patches --target <clone>");
    expect(verifyForkPatches(CLONE).issues).toStrictEqual([]);
  });
});

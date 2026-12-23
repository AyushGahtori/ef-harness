// covers: reading a whole tree with one git process gives the same text one read per file did
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { snapshotFiles } from "../../src/feature-integrator/trees.js";
import { gitOk } from "../../src/merge-queue/git.js";

it("reads every text file exactly, and leaves binary files out", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "ef-snapshot-"));
  const files: Record<string, string> = {
    "a.txt": "héllo — ✓\nsecond line\n",
    "no-newline.txt": "no newline",
    "empty.txt": "",
    "same.txt": "no newline",
    "dir/blank-end.txt": "two blank lines\n\n\n",
  };
  try {
    mkdirSync(path.join(repo, "dir"));
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(repo, name), text);
    writeFileSync(path.join(repo, "image.bin"), Buffer.from([0, 255, 254, 10, 0]));
    gitOk(repo, ["init", "--initial-branch=main"]);
    gitOk(repo, ["-c", "core.autocrlf=false", "add", "-A"]);
    gitOk(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "b"]);
    expect(Object.fromEntries(await snapshotFiles(repo, "HEAD"))).toEqual(files);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 60_000);

// Many records are written and read with one git process each way, and come back byte for byte.
import { execFileSync } from "node:child_process";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { writeBlobs } from "../../src/exporter/git-fast-import-writer.js";
import { readBlobsAtPaths } from "../../src/rehydration/git-commands.js";

describe("batched git reads and writes", () => {
  it("keeps line endings and non-English text, and leaves out a file that is not there", () => {
    const repo = tempDir("batch");
    const git = (args: string[], input?: string): string => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
    git(["init", "-q"]);
    git(["config", "core.autocrlf", "true"]);
    const contents = ["one\r\ntwo\r\n", "café अ \n", "", "no newline"];
    const ids = writeBlobs(repo, contents);
    expect(ids).toEqual(contents.map((content) => git(["hash-object", "--stdin"], content)));
    const tree = git(["mktree"], ids.map((id, index) => `100644 blob ${id}\tf${index}\n`).join(""));
    expect(readBlobsAtPaths(repo, tree, ["f0", "gone", "f1", "f2", "f3"])).toEqual({
      f0: contents[0], f1: contents[1], f2: contents[2], f3: contents[3],
    });
  });
});

/**
 * Two processes that start at once both need the same helper program. Each compiles under its own name and moves the
 * finished file into place: two compilers never write one file, and nobody runs a half-written one.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { publishCompiled } from "../../src/job-objects/publish-compiled.js";

describe("publishing a compiled helper", () => {
  it("compiles beside the target and leaves only the finished file", () => {
    const directory = tempDir("publish-compiled");
    const target = path.join(directory, "helper.exe");
    publishCompiled(target, (out) => {
      expect(out).not.toBe(target);
      expect(path.dirname(out)).toBe(directory);
      expect(fs.existsSync(target)).toBe(false);
      fs.writeFileSync(out, "MZ-built");
    });
    expect(fs.readFileSync(target, "utf8")).toBe("MZ-built");
    expect(fs.readdirSync(directory)).toEqual(["helper.exe"]);
  });

  it("takes the other process's file when that one was there first", () => {
    const directory = tempDir("publish-compiled");
    const target = path.join(directory, "helper.exe");
    publishCompiled(target, () => {
      // The other compiler finished while this one failed on its own output.
      fs.writeFileSync(target, "MZ-theirs");
      throw new Error("could not write the output file");
    });
    expect(fs.readFileSync(target, "utf8")).toBe("MZ-theirs");
  });

  it("says why when nobody made the file", () => {
    const target = path.join(tempDir("publish-compiled"), "helper.exe");
    expect(() =>
      publishCompiled(target, () => {
        throw new Error("no compiler here");
      }),
    ).toThrow("no compiler here");
  });
});

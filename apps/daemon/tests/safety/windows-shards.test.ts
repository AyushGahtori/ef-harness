// covers: AREA-CI — a test file that needs Windows and is in no shard fails here, before the Windows run
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { shardProblems } from "../../../../scripts/ci/run-shard.mjs";

describe("the Windows proof's file lists", () => {
  it("hold every test file that behaves differently on Windows, and only files that exist", () => {
    expect((shardProblems as () => string[])()).toEqual([]);
  });
});

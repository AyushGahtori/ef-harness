// covers: AREA-TOOLING — a dev run strips inspector flags from NODE_OPTIONS (no debugger on 9229) and keeps every other Node option
import { describe, expect, it } from "vitest";
import { stripInspectFlags } from "./ef.mjs";

describe("stripInspectFlags", () => {
  it("removes --inspect, --inspect=port, --inspect-brk and --inspect-port, and keeps other options", () => {
    expect(stripInspectFlags("--max-old-space-size=4096 --inspect --enable-source-maps")).toBe("--max-old-space-size=4096 --enable-source-maps");
    expect(stripInspectFlags("--inspect=9229")).toBe("");
    expect(stripInspectFlags("--inspect-brk=5858 --no-warnings")).toBe("--no-warnings");
    expect(stripInspectFlags("--inspect-port=9300")).toBe("");
  });

  it("returns null when there is nothing to remove, so the environment is left as it is", () => {
    expect(stripInspectFlags("--max-old-space-size=4096")).toBeNull();
    expect(stripInspectFlags("")).toBeNull();
    expect(stripInspectFlags(undefined)).toBeNull();
  });

  it("does not touch an option that only contains the word inspect", () => {
    expect(stripInspectFlags("--no-inspect-ui")).toBeNull();
  });
});

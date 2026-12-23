// covers: AREA-EXEC — a worker is offered only tools that work, and a refused command says what to use instead
import { describe, expect, it } from "vitest";
import { allowedTools, commandAlternative } from "../../src/executor/normalize.js";
import { NATIVE_TOOL_CATALOG } from "../../src/executor/types.js";

describe("offered tools", () => {
  it.each(["str_replace", "search_replace", "apply_patch"] as const)("offers only the %s edit format, plus delete and rename", (format) => {
    const allowed = allowedTools(NATIVE_TOOL_CATALOG, format);
    expect(allowed.filter((name) => ["str_replace", "search_replace", "apply_patch"].includes(name))).toEqual([format]);
    expect(allowed).toEqual(expect.arrayContaining(["write_new_file", "replace_lines", "delete_file", "rename_file"]));
  });
});

describe("a refused command", () => {
  it("says what to do instead", () => {
    expect(commandAlternative("command denied (network_installer): npm installer invocation is denied")).toContain("package.json");
    expect(commandAlternative("command denied (git_commit): git commit is denied")).toContain("EF commits");
    expect(commandAlternative("command denied (not_allowlisted): rm is not on the command allowlist")).toContain("delete_file");
    expect(commandAlternative("command denied (not_allowlisted): npx is not on the command allowlist")).toContain("pnpm exec");
    expect(commandAlternative("command timed out")).toBe("");
  });
});

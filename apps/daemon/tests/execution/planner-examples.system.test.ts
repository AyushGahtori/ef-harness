// covers: AREA-EXECUTION — a planner's example is run when it can be, and said to be unrun when it cannot
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { buildDriverSource, coerceExpected, runnableExample, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";
import { unrunnableChecks } from "../../src/pipeline/unrunnable-checks.js";

const spec = (input: string, expected: string, exportName = "add"): AcceptanceCheckSpec => ({
  checkId: "c",
  checkVersion: 1,
  requirementId: "r",
  visibility: "visible",
  kind: "unit",
  surface: "unit",
  entryPoint: "store.mjs",
  exportName,
  input,
  expected: coerceExpected(expected),
  assertion: "expect(res).toBe(1)",
});

describe("planner examples", () => {
  const dir = tempDir("planner-examples");
  fs.writeFileSync(
    path.join(dir, "store.mjs"),
    'export const add = (title) => { if (!title) { const e = new Error("title is required"); e.code = "INVALID_INPUT"; throw e; } return { ok: true, id: "a1", title }; };\nexport const crash = () => null.x;\n',
  );
  const run = (check: AcceptanceCheckSpec): string => {
    const runnable = runnableExample(check)!;
    try {
      return (JSON.parse(execFileSync(process.execPath, ["-e", buildDriverSource(runnable, dir)], { cwd: dir, encoding: "utf8" })) as { status: string }).status;
    } catch (error) {
      return (JSON.parse(String((error as { stdout: string }).stdout)) as { status: string }).status;
    }
  };

  it("runs a literal shape and a refusal, and fails what does not hold", () => {
    expect(run(spec('["milk"]', "{ ok: true, id: string, title: 'milk' }"))).toBe("pass");
    expect(run(spec('add called with ["milk"]', "{ ok: true, id: string, title: 'milk' }"))).toBe("pass");
    expect(run(spec('["milk"]', "{ ok: true, id: number }"))).toBe("fail");
    expect(run(spec('[""]', "throws INVALID_INPUT"))).toBe("pass");
    expect(run(spec('[""]', "throws NOT_FOUND"))).toBe("fail");
    expect(run(spec('["milk"]', "throws INVALID_INPUT"))).toBe("fail");
    expect(run(spec("[]", "throws an error", "crash"))).toBe("fail");
  });

  it("extracts JSON arguments from 'fn called with [...]' wrappers and rejects prose descriptions", () => {
    const extracted = runnableExample(spec('add called with ["milk"]', '{"ok":true,"id":"a1","title":"milk"}'));
    expect(extracted?.input).toBe('["milk"]');
    expect(runnableExample(spec("add called with an empty string", '{"ok":false}'))).toBeNull();
    expect(runnableExample(spec('["x"]', "view keeps status 'completed' and carries priorStatus 'active'"))).toBeNull();
    expect(runnableExample(spec("row with status 'completed' and prior_status 'active'", '{"status":"completed"}'))).toBeNull();
  });

  it("does not run prose or pseudocode, and says which checks those are", () => {
    expect(runnableExample(spec('add("x") then remove(1)', "throws INVALID_INPUT"))).toBeNull();
    expect(runnableExample(spec('["x"]', "{ the saved item }"))).toBeNull();
    expect(runnableExample(spec("an empty title", "throws INVALID_INPUT"))).toBeNull();
    const check = (id: string, input: string, expected: string) => ({ id, kind: "unit", entry_point: "store.mjs", example: { input, expected, assertion: "expect(1)" } });
    expect(unrunnableChecks({ tasks: [{ checks: [check("good", '["a"]', "1"), check("bad", "add then list", "[{...}]")] }] })).toEqual(["bad"]);
  });
});

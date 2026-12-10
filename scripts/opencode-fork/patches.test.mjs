// covers: AREA-FORK — patch kit shape and self-check, engine anchors, branding-scan scope, F22 PowerShell rm and gitbash translation
// The clone-dependent checks (dry-run against the sibling fork clone, real git) live in patches.release.test.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { applyEdit, applySteps, createStore, PatchError } from "./engine.mjs";
import { F22_PS_RM_SOURCE, FORK_PATCHES } from "./patches.mjs";
import { addedLinesOf, isKeptUpstreamIdentifier, selfCheckPatchKit } from "./verify-patches.mjs";

const scratchRoots = [];
afterAll(() => {
  for (const dir of scratchRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-kit-"));
  scratchRoots.push(dir);
  return dir;
}

/** Runs fn and returns what it threw. Fails the test when nothing is thrown. */
function thrownBy(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the function to throw");
}

describe("patch kit shape", () => {
  it("has contiguous ids F1..FN and passes the self-check", () => {
    const res = selfCheckPatchKit();
    expect(res.issues).toStrictEqual([]);
    expect(res.ok).toBe(true);
    expect(res.count).toBe(FORK_PATCHES.length);
  });

  it("every edit has steps or create(), and marker arrays", () => {
    for (const patch of FORK_PATCHES) {
      for (const edit of patch.edits) {
        expect(typeof edit.create === "function" || Array.isArray(edit.steps), `${patch.id} ${edit.file}`).toBe(true);
        expect(edit.requiredMarkers.length > 0, `${patch.id} ${edit.file} has no requiredMarkers`).toBe(true);
        expect(Array.isArray(edit.forbiddenMarkers), `${patch.id} ${edit.file}`).toBe(true);
      }
    }
  });

  it("the F11 tray module has every required marker and parses as TypeScript", () => {
    const f11 = FORK_PATCHES.find((p) => p.id === "F11");
    const tray = f11.edits.find((e) => e.file === "packages/desktop/src/main/system-tray.ts");
    const source = tray.create(null, { patchId: "F11", file: tray.file });
    for (const marker of tray.requiredMarkers) expect(source.includes(marker), `missing ${marker}`).toBe(true);
    const out = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      fileName: "system-tray.ts",
    });
    expect(out.diagnostics ?? []).toStrictEqual([]);
  });

  it("the F19 core test template has its markers and parses as TypeScript", () => {
    const f19 = FORK_PATCHES.find((p) => p.id === "F19");
    const test = f19.edits.find((e) => e.file === "packages/core/test/model-default-refusal.test.ts");
    const source = test.create(null, { patchId: "F19", file: test.file });
    for (const marker of test.requiredMarkers) expect(source.includes(marker), `missing ${marker}`).toBe(true);
    const out = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      fileName: "model-default-refusal.test.ts",
    });
    expect(out.diagnostics ?? []).toStrictEqual([]);
  });
});

describe("engine", () => {
  const ctx = { patchId: "FX", file: "a.ts" };

  it("replaces a unique anchor and reports the patch id and file when the anchor is missing", () => {
    expect(applySteps("one two", [["two", "three"]], ctx)).toBe("one three");
    expect(thrownBy(() => applySteps("one two", [["four", "x"]], ctx))).toSatisfy(
      (e) => e instanceof PatchError && e.patchId === "FX" && e.file === "a.ts" && /anchor not found/.test(e.message),
    );
  });

  it("refuses an ambiguous anchor unless all:true is given", () => {
    expect(thrownBy(() => applySteps("x x", [["x", "y"]], ctx))).toSatisfy((e) => /matches 2 times/.test(e.message));
    expect(applySteps("x x", [["x", "y", { all: true }]], ctx)).toBe("y y");
  });

  it("applies an LF anchor to CRLF text through the store, and keeps CRLF on write", () => {
    const root = scratch();
    const file = "f.ts";
    fs.writeFileSync(path.join(root, file), 'const a = 1\r\nconst b = "old"\r\n', "utf8");
    const patch = { id: "FX", edits: [] };
    const edit = {
      file,
      steps: [['const b = "old"\n', 'const b = "new"\n']],
      requiredMarkers: ['const b = "new"'],
      forbiddenMarkers: ['"old"'],
    };
    const res = applyEdit(patch, edit, createStore(root));
    expect(res.status).toBe("patched");
    expect(fs.readFileSync(path.join(root, file), "utf8")).toBe('const a = 1\r\nconst b = "new"\r\n');
  });

  it("reports already-applied when the markers are present and never writes", () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, "g.ts"), 'export const v = "EF Harness"\n', "utf8");
    const edit = { file: "g.ts", steps: [], requiredMarkers: ['"EF Harness"'], forbiddenMarkers: [] };
    const res = applyEdit({ id: "FX", edits: [] }, edit, createStore(root));
    expect(res.status).toBe("already-applied");
    expect(res.changed).toBe(false);
  });

  it("refuses to overwrite an existing file that lacks the patch markers", () => {
    const root = scratch();
    fs.writeFileSync(path.join(root, "h.ts"), "something else\n", "utf8");
    const edit = { file: "h.ts", create: () => "// EF\n", requiredMarkers: ["// EF"], forbiddenMarkers: [] };
    expect(thrownBy(() => applyEdit({ id: "FX", edits: [] }, edit, createStore(root)))).toSatisfy(
      (e) => /refusing to overwrite/.test(e.message),
    );
  });
});

describe("branding scan scope", () => {
  it("only reports added lines, and keeps upstream compatibility identifiers", () => {
    expect(addedLinesOf({ file: "x", create: () => "" })).toBe(null);
    const lines = addedLinesOf({ file: "x", steps: [["a", "const app = \"ef-harness\"\nopencode://open"]] });
    expect(lines.has('const app = "ef-harness"')).toBe(true);
    expect(isKeptUpstreamIdentifier('import c from "opencode.json"', 16, "opencode")).toBe(true);
    expect(isKeptUpstreamIdentifier('const x = "opencode://open"', 12, "opencode")).toBe(false);
    expect(isKeptUpstreamIdentifier("process.env.OPENCODE_TEST_HOME", 13, "OPENCODE")).toBe(true);
  });
});

describe("F22 PowerShell rm translation (used only when Git Bash is absent)", () => {
  const js = ts.transpileModule(F22_PS_RM_SOURCE, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", js)(mod, mod.exports);
  const psCommand = mod.exports.psCommand;

  it("translates rm -rf and rm -fr to Remove-Item -Recurse -Force with the same targets", () => {
    expect(psCommand("rm -rf ./dist")).toBe("Remove-Item -Recurse -Force ./dist");
    expect(psCommand("rm -fr build out")).toBe("Remove-Item -Recurse -Force build out");
    expect(psCommand('rm -r -f "my dir"')).toBe('Remove-Item -Recurse -Force "my dir"');
    expect(psCommand("  rm -R ../x")).toBe("Remove-Item -Recurse -Force ../x");
  });

  it("leaves a plain non-recursive rm and non-rm commands unchanged", () => {
    expect(psCommand("rm file.txt")).toBe("rm file.txt");
    expect(psCommand("git status")).toBe("git status");
    expect(psCommand("echo rm -rf x")).toBe("echo rm -rf x");
  });

  it("leaves a compound command unchanged rather than translating part of it", () => {
    expect(psCommand("rm -rf dist && echo done")).toBe("rm -rf dist && echo done");
    expect(psCommand("rm -rf $HOME")).toBe("rm -rf $HOME");
  });
});

describe("F22 gitbash lookup", () => {
  const f22 = FORK_PATCHES.find((patch) => patch.id === "F22");
  const step = f22.edits[0].steps.find((pair) => pair[0].includes("if (!git) return"));
  const replacement = step ? step[1] : "";
  const body = replacement.slice(0, replacement.lastIndexOf("}"));
  const source = `
let findGit = () => undefined;
function stat(file) {
  return fs.statSync(file, { throwIfNoEntry: false }) ?? undefined;
}
function findExecutable(name, bin) {
  return findGit(name, bin);
}
export function useFinder(fn) { findGit = fn; }
export function gitbash(bin) {
${body}
}
`;
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "fs", "path", js)(mod, mod.exports, fs, path);
  const { gitbash, useFinder } = mod.exports;

  it("the F22 gitbash step exists and no longer returns before the Program Files check", () => {
    expect(step, "F22 gitbash step is missing").toBeTruthy();
    expect(replacement.includes("if (!git) return"), "gitbash still returns before the Program Files check").toBe(false);
  });

  it("finds %ProgramFiles%\\Git\\bin\\bash.exe when git is not on PATH", () => {
    const root = scratch();
    const bash = path.join(root, "Git", "bin", "bash.exe");
    fs.mkdirSync(path.dirname(bash), { recursive: true });
    fs.writeFileSync(bash, "not-a-real-bash");
    const previous = process.env.ProgramFiles;
    process.env.ProgramFiles = root;
    useFinder(() => undefined);
    try {
      expect(gitbash(undefined)).toBe(bash);
    } finally {
      if (previous === undefined) delete process.env.ProgramFiles;
      else process.env.ProgramFiles = previous;
    }
  });
});

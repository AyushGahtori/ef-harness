// covers: AREA-SANDBOX — a chain of build tools joined only by && is split for the Windows guard; any other shape stays one command
import { tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CommandPolicyEvaluator } from "../../src/harness-run/command-policy.js";
import { buildChainSegments } from "../../src/harness-run/package-manager.js";

const roots: string[] = [];
const policy = new CommandPolicyEvaluator();

afterAll(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A worktree with a project-installed typescript, so `tsc` is rewritable, and a plain script `x.js`. */
function fixture(): string {
  const root = tempDir("efh-chain");
  roots.push(root);
  fs.mkdirSync(path.join(root, "node_modules", "typescript", "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "node_modules", "typescript", "package.json"),
    JSON.stringify({ name: "typescript", bin: { tsc: "bin/tsc" } }),
  );
  fs.writeFileSync(path.join(root, "node_modules", "typescript", "bin", "tsc"), "#!/usr/bin/env node\n");
  fs.writeFileSync(path.join(root, "x.js"), "");
  return root;
}

/** The split of a command the policy allows, as argv per segment; null when it is not split. */
function split(command: string, root: string): string[][] | null {
  const decision = policy.evaluate({ command, worktreePath: root, cwd: root });
  // The policy must allow the command, or the splitting is never reached and the test proves nothing.
  expect(decision.allowed, `policy allows: ${command}`).toBe(true);
  const chain = buildChainSegments(decision.segments, root);
  return chain === null ? null : chain.map((segment) => [...segment.argv]);
}

describe("buildChainSegments: splits what can start on its own", () => {
  it("splits build tools joined only by &&, in order", () => {
    const root = fixture();
    expect(split("pnpm run lint && pnpm run typecheck", root)).toEqual([
      ["pnpm", "run", "lint"],
      ["pnpm", "run", "typecheck"],
    ]);
    expect(split("tsc --noEmit && tsc", root)).toEqual([["tsc", "--noEmit"], ["tsc"]]);
    expect(split("vitest run && eslint src", root)).toEqual([["vitest", "run"], ["eslint", "src"]]);
    expect(split("pnpm run a && pnpm run b && pnpm run c", root)).toHaveLength(3);
  });

  it("keeps a quoted && inside its argument, which stays whole", () => {
    const root = fixture();
    expect(split('tsc "a && b" && tsc', root)).toEqual([["tsc", "a && b"], ["tsc"]]);
  });
});

describe("buildChainSegments: any other shape stays one command", () => {
  it("does not split a single command, even one with a quoted &&", () => {
    const root = fixture();
    expect(split("pnpm run lint", root)).toBeNull();
    expect(split('pnpm run "lint && typecheck"', root)).toBeNull();
    expect(split('tsc "a && b"', root)).toBeNull();
  });

  it("does not split when a segment is not a build tool", () => {
    const root = fixture();
    expect(split("pnpm run lint && git status", root)).toBeNull();
    expect(split("pnpm run lint && node x.js", root)).toBeNull();
    expect(split("node x.js && pnpm run lint", root)).toBeNull();
  });

  it("does not split when the second segment is no build tool, whatever the policy allows", () => {
    // The policy refuses `rm` outright, so the engine never reaches this with a real decision; the decision is built by hand.
    const root = fixture();
    const segment = (argv: string[], operator: "&&" | null) => ({ operator, argv, redirects: [] });
    expect(buildChainSegments([segment(["pnpm", "run", "a"], null), segment(["rm", "-rf", "x"], "&&")], root)).toBeNull();
  });

  it("does not split when a segment quotes an && that makes it no build tool", () => {
    const root = fixture();
    expect(split('vitest run && eslint "a && b"', root)).toBeNull();
  });

  it("does not split a chain with any operator other than &&", () => {
    const root = fixture();
    expect(split("pnpm run lint || pnpm run typecheck", root)).toBeNull();
    expect(split("pnpm run lint ; pnpm run typecheck", root)).toBeNull();
    expect(split("pnpm run lint | pnpm run typecheck", root)).toBeNull();
  });

  it("does not split a chain with a redirect in any segment", () => {
    const root = fixture();
    expect(split("pnpm run lint > out.txt && pnpm run typecheck", root)).toBeNull();
    expect(split("pnpm run lint 2>&1 && pnpm run typecheck", root)).toBeNull();
  });
});

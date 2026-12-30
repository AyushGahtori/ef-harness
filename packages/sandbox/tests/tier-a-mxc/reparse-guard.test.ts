import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { hasUnsafeWindowsPathSyntax, scanWorktreeLinkSafety } from "../../src/tier-a-mxc/reparse-guard.js";

describe("V2 P2.2 worktree reparse-point, hardlink, and Windows path-syntax guard", () => {
  it("passes a clean worktree and exempts read-only node_modules CAS links", () => {
    const wt = tempDir("ef-link-clean");
    const outside = tempDir("ef-link-cas");
    fs.mkdirSync(path.join(wt, "src"), { recursive: true });
    fs.writeFileSync(path.join(wt, "src", "index.ts"), "export const x = 1;\n");
    fs.mkdirSync(path.join(wt, "node_modules"), { recursive: true });
    fs.symlinkSync(outside, path.join(wt, "node_modules", "pkg"), "junction");

    const res = scanWorktreeLinkSafety(wt);
    expect(res.ok).toBe(true);
    expect(res.findings).toEqual([]);
  });

  it("blocks junctions/symlinks escaping the worktree and hardlinks outside CAS", () => {
    const wt = tempDir("ef-link-bad");
    const outside = tempDir("ef-link-outside");
    const secretFile = path.join(outside, "secret.txt");
    fs.writeFileSync(secretFile, "top-secret");

    fs.symlinkSync(outside, path.join(wt, "escape-dir"), "junction");
    fs.linkSync(secretFile, path.join(wt, "hardlinked-secret.txt"));

    const res = scanWorktreeLinkSafety(wt);
    expect(res.ok).toBe(false);
    expect(res.findings.some((f) => f.kind === "symlink_escape" && f.path === "escape-dir")).toBe(true);
    expect(res.findings.some((f) => f.kind === "hardlink_outside_cas" && f.path === "hardlinked-secret.txt")).toBe(true);
  });

  it("flags Windows extended device prefixes, UNC loopback, and NTFS alternate data streams", () => {
    expect(hasUnsafeWindowsPathSyntax("\\\\?\\C:\\Windows\\System32")).toBe(true);
    expect(hasUnsafeWindowsPathSyntax("\\\\localhost\\c$\\Users")).toBe(true);
    expect(hasUnsafeWindowsPathSyntax("C:\\work\\file.txt:hidden")).toBe(true);
    expect(hasUnsafeWindowsPathSyntax("C:\\work\\src\\index.ts")).toBe(false);
  });
});

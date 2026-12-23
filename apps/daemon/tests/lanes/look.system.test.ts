// covers: AREA-CHAT — M2 Look: a code question is answered from tracked files, never from secrets
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { looksLikeCodeQuestion, lookNote } from "../../src/lanes/look.js";

describe("a question about the code", () => {
  it("gets the matching files, not the settings file, and writes nothing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-look-"));
    try {
      fs.mkdirSync(path.join(dir, "src"));
      fs.writeFileSync(path.join(dir, "src", "login.ts"), "export function login() { return 'session'; }\n");
      fs.writeFileSync(path.join(dir, "src", "cart.ts"), "export const cart = [];\n");
      fs.writeFileSync(path.join(dir, ".env"), "LOGIN_PASSWORD=hunter2\n");
      const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { windowsHide: true });
      // EF's own click-through script says the same words and is not part of the app.
      fs.mkdirSync(path.join(dir, "features", "F-Login"), { recursive: true });
      fs.writeFileSync(path.join(dir, "features", "F-Login", "journey.test.mjs"), "// login work here\n");
      git("init");
      git("add", "-A");

      const note = lookNote(dir, "how does login work here?");
      expect(note).toContain("--- src/login.ts ---");
      expect(note).not.toContain("hunter2");
      expect(note).not.toContain("cart.ts");
      expect(note).not.toContain("journey.test.mjs");
      expect(lookNote(dir, "where is the zebra handled?")).toBe("");
      expect(looksLikeCodeQuestion("how does login work here?")).toBe(true);
      expect(looksLikeCodeQuestion("thanks, looks good")).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

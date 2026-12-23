// covers: AREA-IPC — two Windows users never share a pipe, ASCII names keep theirs, and every copy of the rule agrees
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sanitizePipeUser } from "../../src/transport/pipe-rule.mjs";

const NAMES = ["Ayush", "Ada Lovelace", "DOMAIN\\Ayush", "", "Иван", "Петр", "José", "日本"];

describe("the pipe name of a user", () => {
  it("is what it always was for an ASCII name, and differs between names in other letters", () => {
    expect(sanitizePipeUser("Ayush")).toBe("Ayush");
    expect(sanitizePipeUser("Ada Lovelace")).toBe("Ada_Lovelace");
    expect(sanitizePipeUser("")).toBe("user");
    expect(sanitizePipeUser("Иван")).toMatch(/^____-[0-9a-f]{8}$/);
    expect(sanitizePipeUser("Иван")).not.toBe(sanitizePipeUser("Петр"));
    expect(sanitizePipeUser("Иван")).toBe(sanitizePipeUser("Иван"));
  });

  it("is the same in the desktop app's copy", () => {
    const template = fs.readFileSync(fileURLToPath(new URL("../../../../scripts/opencode-fork/templates/harnessd-status.ts.tmpl", import.meta.url)), "utf8");
    const source = /function sanitize\(name: string\): string \{[\s\S]*?\r?\n\}/.exec(template)?.[0] ?? "";
    const copy = new Function(`${stripTypeScriptTypes(source)}; return sanitize;`)() as (name: string) => string;
    for (const name of NAMES) expect(copy(name), name).toBe(sanitizePipeUser(name));
  });

  it("is the same in the dev launcher", () => {
    const dev = fs.readFileSync(fileURLToPath(new URL("../../../../opencode/packages/desktop/script/dev.ts", import.meta.url)), "utf8");
    const lines = /const efUser = userInfo\(\)\.username[\s\S]*?\+ efSuffix\r?\n/.exec(dev)?.[0] ?? "";
    for (const name of NAMES) {
      const env: Record<string, string> = {};
      new Function("userInfo", "process", "join", lines + '    : ""')(() => ({ username: name }), { env, platform: "win32" }, () => "");
      expect(env.EF_HARNESS_PIPE, name).toBe(`\\\\.\\pipe\\efharness-dev-${sanitizePipeUser(name)}`);
    }
  });
});

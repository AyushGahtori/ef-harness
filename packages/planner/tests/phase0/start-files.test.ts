// covers: AREA-PLAN — the files a person starts an app with, and the page that says where things are
import { describe, expect, it } from "vitest";
import { appFiles, isUntouchedAppFile, READ_ME, START_CMD, START_SCRIPT, START_SH } from "../../src/phase0/index.js";

const files = appFiles({ othersCanOpen: false, database: true });

describe("the start files of a built app", () => {
  it("are known as EF's own until somebody changes one, whatever the line endings", () => {
    for (const text of Object.values(files)) {
      expect(isUntouchedAppFile(text)).toBe(true);
      expect(isUntouchedAppFile(text.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"))).toBe(true);
      expect(isUntouchedAppFile(`${text}mine\n`)).toBe(false);
    }
    expect(isUntouchedAppFile("# Read me first\nMy own notes.\n")).toBe(false);
  });

  it("have a Windows file in plain letters with Windows line endings and nodejs.org for a missing Node.js", () => {
    const cmd = files[START_CMD]!;
    expect([...cmd].every((letter) => letter.charCodeAt(0) < 128)).toBe(true);
    expect(cmd.split("\r\n").length).toBeGreaterThan(10);
    expect(cmd.replaceAll("\r\n", "")).not.toContain("\n");
    expect(cmd).toContain("https://nodejs.org");
    expect(files[START_SH]!.startsWith("#!/bin/sh\n")).toBe(true);
    expect(files[START_SH]).not.toContain("\r");
  });

  it("start the page with words for the person, not with EF's check value", () => {
    const lines = files[READ_ME]!.trimEnd().split("\n");
    expect(lines.slice(0, 3).join(" ")).not.toContain("check value");
    expect(lines.at(-1)).toMatch(/^<!-- EF file, check value [0-9a-f]{16} -->$/);
  });

  it("say only what is true for this app", () => {
    const own = files[READ_ME]!;
    expect(own).toContain("http://127.0.0.1:3000/");
    expect(own).toContain("Only this computer can open it.");
    expect(own).toContain("db/app.sqlite");
    expect(own).not.toContain("\u2014");
    const shared = appFiles({ othersCanOpen: true, database: false })[READ_ME]!;
    expect(shared).toContain("Other devices on the same Wi-Fi");
    expect(shared).toContain("This app has no data file in this folder.");
    expect(shared).not.toContain("app.sqlite");
    expect(files[START_SCRIPT]).toContain("--strictPort");
  });
});

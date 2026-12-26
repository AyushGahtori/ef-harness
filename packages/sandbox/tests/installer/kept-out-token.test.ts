// covers: AREA-SANDBOX — an install that lacks a token EF keeps out says so in one sentence
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { keptOutTokenNotice } from "../../src/installer/env.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-token-"));
fs.writeFileSync(path.join(dir, ".npmrc"), "//registry.example.test/:_authToken=${NPM_TOKEN}\n");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const env = { HOME: path.join(dir, "home"), NPM_TOKEN: "value-that-must-not-be-said" };

describe("a private token EF keeps out", () => {
  it("is named, with what to do, and never its value", () => {
    const said = keptOutTokenNotice(dir, "npm error code E401", env)!;
    expect(said).toContain("needs the private token NPM_TOKEN");
    expect(said).toContain("in your home folder");
    expect(said).not.toContain("value-that-must-not-be-said");
  });

  it("is not blamed for another failure, or once the person's own file names it", () => {
    expect(keptOutTokenNotice(dir, "ETIMEDOUT", env)).toBeNull();
    fs.mkdirSync(env.HOME, { recursive: true });
    fs.writeFileSync(path.join(env.HOME, ".npmrc"), "//registry.example.test/:_authToken=${NPM_TOKEN}\n");
    expect(keptOutTokenNotice(dir, "npm error code E401", env)).toBeNull();
  });
});

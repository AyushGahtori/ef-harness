// covers: AREA-PLUGIN — a full disk, a read-only folder or a distrusted drive is said in words a person can act on
import { describe, expect, it } from "vitest";
import { plainFailure } from "../src/server/reason-text.js";
import { isNetworkAddress } from "../src/server/project-place-flow.js";
import { unsentText } from "../src/server/turn.js";

describe("plainFailure", () => {
  it.each([
    ["ENOSPC: no space left on device, write", /disk is full/],
    ["EPERM: operation not permitted, mkdir 'D:\\locked\\.ef-harness'", /cannot write there/],
    ["EROFS: read-only file system, open 'E:\\x'", /cannot write there/],
    ["EBUSY: resource busy or locked, unlink 'C:\\a\\b.exe'", /in use by another program/],
    ["git add failed: fatal: detected dubious ownership in repository at '//server/share/app'", /network or USB drive/],
    ["git add failed: error: open(\"a/b\"): Filename too long", /path is too long/],
  ])("explains %s", (raw, expected) => {
    const said = plainFailure(new Error(raw));
    expect(said).toMatch(expected);
    expect(said).toContain(raw.slice(0, 40));
  });

  it("passes any other message through unchanged", () => {
    expect(plainFailure(new Error("Pick a project folder, not a drive root."))).toBe("Pick a project folder, not a drive root.");
  });
});

describe("unsentText with no AI connected", () => {
  it.each(["No enabled provider key is configured in Settings under EF Harness.", "Add a provider key in Settings under EF Harness to get a reply."])(
    "asks for a key instead of a resend that cannot work: %s",
    (reason) => expect(unsentText(reason)).toMatch(/^There is no model key yet\./),
  );
});

describe("isNetworkAddress", () => {
  it.each(["\\\\server\\share\\app", "//server/share/app"])("refuses %s", (folder) => expect(isNetworkAddress(folder)).toBe(true));
  it.each(["C:\\Users\\José\\app", "Z:\\shared\\app", "\\\\?\\C:\\very\\long", "/home/me/app"])("allows %s", (folder) => expect(isNetworkAddress(folder)).toBe(false));
});

// covers: AREA-PACKAGING — the installer changes still apply to the app's installer.nsh, and leave a long Path alone
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { forkLicenseSourcePath } from "./lib/fusion-staging.mjs";
import { buildFusionNsisInclude } from "./lib/nsis-fusion.mjs";
import { patchInstallerNsh } from "./lib/nsis-patch.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// The copy a release is built from.
const installerNsh = fs.readFileSync(path.join(repo, "opencode", "packages", "desktop", "resources", "windows", "installer.nsh"), "utf8");

describe("the installer's user Path entry", () => {
  const nsh = buildFusionNsisInclude();
  const macro = (name) => nsh.slice(nsh.indexOf(`!macro ${name} `), nsh.indexOf("!macroend", nsh.indexOf(`!macro ${name} `)));

  // Uninstalling must give back the Path exactly: GitHub's Windows machine showed it did not.
  it("keeps a closing ; when adding, and removes nothing but its own entry", () => {
    expect(macro("efAddDirToUserPath")).toContain('StrCpy $0 "$0${dirValue};"');
    const remove = macro("efRemoveDirFromUserPath");
    expect(remove).toContain('${UnStrRep} $0 "$0" ";${dirValue};" ";"');
    expect(remove).not.toContain('";;"');
  });
});

describe("patchInstallerNsh", () => {
  it("applies every change to the installer script a release is built from", () => {
    const patched = patchInstallerNsh(installerNsh);
    expect(patched).toContain('!insertmacro efAddDirToUserPath "$INSTDIR\\resources\\bin"');
    expect(patched).toContain('!insertmacro efRemoveDirFromUserPath "$INSTDIR\\resources\\bin"');
    expect(patched).toContain("!insertmacro efUninstallService");
    expect(patched).toContain("still running after 60 seconds");
  });

  it("applies the same with Windows line endings", () => {
    const crlf = installerNsh.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    expect(patchInstallerNsh(crlf)).toBe(patchInstallerNsh(installerNsh));
  });

  it("stops when an anchor is gone, instead of building an installer without the change", () => {
    expect(() => patchInstallerNsh(installerNsh.replace("leaveSharedInstall\n", "gone\n").replace("leaveSharedInstall\r\n", "gone\r\n"))).toThrow(/NSIS anchor/);
  });
});

describe("the PATH change", () => {
  it("never writes back a Path that NSIS could not read whole", () => {
    const include = buildFusionNsisInclude();
    expect(include).toContain('EnumRegValue $1 HKCU "Environment" $2');
    expect(include.match(/\$\{NSIS_MAX_STRLEN\} - 4/g)).toHaveLength(2);
  });
});

describe("the licence notice a build ships", () => {
  it("comes from the app being built, and from the copy in this repository when a release runs without a sibling clone", () => {
    expect(forkLicenseSourcePath("some-app")).toBe(path.resolve("some-app", "packages", "desktop", "resources", "THIRD_PARTY_LICENSES.md"));
    expect(forkLicenseSourcePath()).toBe(path.join(repo, "opencode", "packages", "desktop", "resources", "THIRD_PARTY_LICENSES.md"));
    expect(fs.statSync(forkLicenseSourcePath()).size).toBeGreaterThan(0);
  });
});

// covers: AREA-PLUGIN — the Windows start script keeps paths under a non-English user name intact
import { describe, expect, it } from "vitest";
import { outsideJobScript } from "../src/server/harnessd/launch.js";

describe("outsideJobScript", () => {
  it("starts with a byte order mark, so Windows PowerShell reads the paths as written", () => {
    const script = outsideJobScript("C:\\Users\\José Иван\\node.exe", ["C:\\Users\\José Иван\\harnessd-main.js"], {
      EF_HARNESS_PROFILE: "C:\\Users\\José Иван\\AppData\\Local\\EFHarness",
    });
    expect(script.charCodeAt(0)).toBe(0xfeff);
    expect(script).toContain("$env:EF_HARNESS_PROFILE = 'C:\\Users\\José Иван\\AppData\\Local\\EFHarness'");
    expect(script).toContain(`-ArgumentList '"C:\\Users\\José Иван\\harnessd-main.js"'`);
  });

  it("doubles every kind of quote PowerShell reads as a quote", () => {
    const script = outsideJobScript("node", [], { NOTE: "it's John’s ‘x’ $y `n" });
    expect(script).toContain("$env:NOTE = 'it''s John’’s ‘‘x’’ $y `n'");
  });
});

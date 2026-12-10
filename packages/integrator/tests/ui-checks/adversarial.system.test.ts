// covers: AREA-VERIFY — catches stage 1 raw hex and hotlinks
import { describe, expect, it } from "vitest";
import { runTokenDisciplineStage } from "../../src/ui-checks/token-discipline-stage.js";
import { HOTLINK_FILE, RAW_HEX_FILE } from "./fixtures.js";

describe("ui-checks adversarial defects", () => {
  it("catches stage 1 raw hex and hotlinks", () => {
    const findings = runTokenDisciplineStage([RAW_HEX_FILE, HOTLINK_FILE]);
    expect(findings.some((f) => f.rule === "ef/no-raw-color")).toBe(true);
    expect(findings.some((f) => f.rule === "ef/no-external-hotlink")).toBe(true);
  });
});

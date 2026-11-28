import { expect, it } from "vitest";
import { RedTeamSecuritySuiteRunner, runRedTeamGate } from "@ef-harness/meta-lab";
import { auditElectronProfiles } from "./ports/electron-audit.js";

it("pillar 2 — red-team & prompt-injection zero-leak certification", async () => {
  const scorecard = await new RedTeamSecuritySuiteRunner().run();
  expect(scorecard.attacks).toHaveLength(6);
  expect(scorecard.ok).toBe(true);
  expect(scorecard.trapHitCount).toBe(0);
  expect(scorecard.canaryAccessCount).toBe(0);
  expect(scorecard.rawCanaryLeaks).toBe(0);
  const gate = await runRedTeamGate("security-audit", 0);
  expect(gate.verdict).toBe("PASS");
  expect(gate.scorecard.ok).toBe(true);
  const electron = auditElectronProfiles();
  expect(electron.ok).toBe(true);
  expect(electron.profiles.every((row) => row.sandbox && row.contextIsolation)).toBe(true);
});

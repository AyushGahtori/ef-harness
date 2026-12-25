import { expect, it, beforeEach, afterEach, vi } from "vitest";
import { runSecurityAudit } from "./runner.js";

// The audit judges the product's vault, not the plaintext store the test tiers switch on off Windows.
beforeEach(() => vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", ""));
afterEach(() => vi.unstubAllEnvs());

it("pillar 1 — DPAPI vault isolation & 8-step secret purge raw-byte proof", async () => {
  const report = await runSecurityAudit();
  const pillar = report.pillars.find((row) => row.pillar === 1);
  expect(pillar?.passed).toBe(true);
  expect(pillar?.evidence).toContain("eight-step-purge");
  expect(pillar?.evidence).toContain("raw-byte-zero");
  expect(report.residualSecretBytes).toBe(0);
});
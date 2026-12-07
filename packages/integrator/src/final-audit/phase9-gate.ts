import { isCertificationReadyToLand } from "../combination/phase9-certifier.js";
import type { CertificationReceipt } from "../combination/types.js";

export interface FinalAuditCertificationGateResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly receipt: CertificationReceipt | null;
}

/**
 * CB-26 / CB-27: Shared Phase 9 CertificationReceipt precondition check for final-audit and landing.
 */
export function verifyFinalAuditCertification(
  receipt: CertificationReceipt | null | undefined,
): FinalAuditCertificationGateResult {
  if (!receipt) {
    return {
      ok: false,
      reasons: ["missing_phase9_certification_receipt"],
      receipt: null,
    };
  }
  const check = isCertificationReadyToLand(receipt);
  return {
    ok: check.ok,
    reasons: check.reasons,
    receipt,
  };
}

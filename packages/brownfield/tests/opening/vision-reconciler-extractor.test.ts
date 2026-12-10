// covers: AREA-BROWN — extractWorkItemsFromVisionReconciler (F-SB-01): skips keep_verified items and resolves missing focus_paths via FocusPathsPort
import { describe, expect, it } from "vitest";
import {
  extractWorkItemsFromVisionReconciler,
  type VisionReconcilerOutput,
} from "../../src/opening/index.js";

describe("extractWorkItemsFromVisionReconciler (F-SB-01)", () => {
  it("skips keep_verified items and resolves missing focus_paths via FocusPathsPort", () => {
    const reconciled: VisionReconcilerOutput = {
      status: "ok",
      reconciled_areas: [
        {
          area_id: "area-auth",
          disposition: "keep_verified",
          fulfillment: "fulfilled",
          rationale: "Existing auth passes all checks.",
          affected_paths: ["src/auth/login.ts"],
        },
        {
          area_id: "area-billing",
          disposition: "partial_complete",
          fulfillment: "partial",
          rationale: "Webhook handler is stubbed.",
          affected_paths: ["src/billing/webhook.ts"],
        },
      ],
      work_items: [
        {
          id: "wi-auth",
          title: "Keep auth",
          kind: "flow_change",
          disposition: "keep_verified",
          target_area_ids: ["area-auth"],
          focus_paths: ["src/auth/login.ts"],
          summary: "Already verified.",
        },
        {
          id: "wi-billing",
          title: "Complete Stripe webhook",
          kind: "new_feature",
          disposition: "partial_complete",
          target_area_ids: ["area-billing"],
          focus_paths: [],
          summary: "Verify signature and persist invoice status.",
        },
      ],
      capability_gaps: [],
    };

    const result = extractWorkItemsFromVisionReconciler(reconciled, {
      focus: {
        focusPathsFor: (req) =>
          req.includes("Stripe") ? ["src/billing/webhook.ts"] : [],
      },
    });

    expect(result.skippedVerifiedAreaIds).toEqual(["area-auth"]);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]?.title).toBe("Complete Stripe webhook");
    expect(result.focusPaths).toEqual(["src/billing/webhook.ts"]);
  });
});

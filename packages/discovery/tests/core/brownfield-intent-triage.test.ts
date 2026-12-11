// covers: AREA-INTAKE — brownfield intent form, rescue prompts, and 5-way triage: supports the 3 intents, F-SB-12 conventions policies, and 5 rescue prompts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWNFIELD_INTENTS,
  CONVENTIONS_POLICIES,
  LocalSqliteKnowledgeGraph,
  RESCUE_PROMPTS,
  TRIAGE_DISPOSITIONS,
  buildBrownfieldIntentForm,
  recordTriageDecisions,
  resolveConventionsPolicy,
} from "../../src/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("brownfield intent form, rescue prompts, and 5-way triage", () => {
  it("supports the 3 intents, F-SB-12 conventions policies, and 5 rescue prompts", () => {
    expect(BROWNFIELD_INTENTS).toEqual(["finish_project", "stabilize", "change"]);
    expect(CONVENTIONS_POLICIES).toEqual(["clean_standards_for_new_code", "match_existing"]);
    expect(RESCUE_PROMPTS).toHaveLength(5);

    expect(resolveConventionsPolicy("finish_project")).toBe("clean_standards_for_new_code");
    expect(resolveConventionsPolicy("stabilize")).toBe("clean_standards_for_new_code");
    expect(resolveConventionsPolicy("change")).toBe("match_existing");
    expect(resolveConventionsPolicy("finish_project", "match_existing")).toBe("match_existing");

    const form = buildBrownfieldIntentForm({
      intent: "finish_project",
      visionSummary: "Complete invoice export and fix checkout.",
      targetAreaIds: ["brownfield:app-area:billing"],
    });
    expect(form.conventionsPolicy).toBe("clean_standards_for_new_code");
    expect(form.rescuePrompts.length).toBeGreaterThanOrEqual(4);
  });

  it("persists 5-way triage dispositions as explicit decision nodes in state.db", () => {
    expect(TRIAGE_DISPOSITIONS).toEqual([
      "keep_verified",
      "keep_with_defects",
      "partial_complete",
      "replace_rebuild",
      "net_new",
    ]);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-triage-"));
    tempDirs.push(dir);
    const kg = new LocalSqliteKnowledgeGraph(path.join(dir, "state.db"));
    try {
      const recorded = recordTriageDecisions(
        kg,
        [
          { areaId: "area-auth", areaName: "auth", disposition: "keep_verified", requirementIds: ["R1"] },
          { areaId: "area-billing", areaName: "billing", disposition: "partial_complete", reason: "stubbed webhooks" },
        ],
        { now: () => 1_700_000_000_000 },
      );

      expect(recorded).toHaveLength(2);
      const authNode = kg.getNode(recorded[0]!.nodeId);
      expect(authNode?.kind).toBe("decision");
      const authFields = JSON.parse(authNode!.fieldsJson) as Record<string, unknown>;
      expect(authFields.basis).toBe("explicit");
      expect(authFields.criterion).toBe("triage:area-auth");
      expect(authFields.value).toBe("keep_verified");

      const billingNode = kg.getNode(recorded[1]!.nodeId);
      const billingFields = JSON.parse(billingNode!.fieldsJson) as Record<string, unknown>;
      expect(billingFields.value).toBe("partial_complete");
    } finally {
      kg.close();
    }
  });
});

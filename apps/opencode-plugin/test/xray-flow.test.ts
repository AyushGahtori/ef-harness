// covers: AREA-PLUGIN — X-Ray flow: the opening text, the ask card, and failure and retry, against a named harnessd double
import { describe, expect, it } from "vitest";

import type { HarnessdEvent } from "../src/server/harnessd/client.js";
import { CANCEL_XRAY, KEEP_RUNNING_XRAY, RETRY_XRAY, SKIP_XRAY, readXraySection, xrayOpeningText } from "../src/server/xray-flow.js";
import { XRAY, setup } from "./support/xray-fixtures.js";

describe("X-Ray opening text", () => {
  it("reads the X-Ray section and states the area counts, anomalies and the largest areas", () => {
    const section = readXraySection({ sections: { xray: XRAY } });
    expect(section?.summary.totalAreas).toBe(4);
    const text = xrayOpeningText(section!);
    expect(text.startsWith("Here's what your repo does today: 4 app areas (2 healthy, 1 degraded, 0 broken, 1 unknown)")).toBe(true);
    expect(text).toContain("5 open anomalies");
    expect(text).toContain("Largest: checkout, auth, admin.");
  });

  it("reads nothing from a snapshot without an X-Ray section, or with another schema", () => {
    expect(readXraySection({ sections: {} })).toBeNull();
    expect(readXraySection({ sections: { xray: { schema: "other@1", areas: [] } } })).toBeNull();
  });
});

describe("XrayFlow failure and retry", () => {
  it("a failed pass gets a plain message and a Retry form; Retry calls brownfield.rescan once", async () => {
    const { flow, calls, says, created, forms } = setup({ "brownfield.rescan": { started: true, projectId: "p1" } });
    const failed: HarnessdEvent = { seq: 9, type: "brownfield.service.failed", payload: { projectId: "p1", message: "git index is locked" } };
    await flow.onEvent(failed, "s1");
    expect(says).toHaveLength(1);
    expect(says[0]?.text).toBe("X-Ray did not finish: git index is locked Nothing in your checkout changed.");
    expect(created[0]?.metadata).toEqual({ kind: "ef.xray_retry" });
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: RETRY_XRAY } });
    expect(calls).toEqual([{ method: "brownfield.rescan", params: {} }]);
    expect(says.at(-1)?.text).toBe("Reading your repo again.");
  });

  it("Not now leaves the repo alone: no rescan", async () => {
    const { flow, calls, forms } = setup({});
    await flow.onEvent({ seq: 9, type: "brownfield.service.failed", payload: { projectId: "p1", message: "boom" } }, "s1");
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: SKIP_XRAY } });
    expect(calls).toEqual([]);
  });

  it("a double click on Retry starts one rescan", async () => {
    const { flow, calls, forms } = setup({ "brownfield.rescan": { started: true } });
    await flow.onEvent({ seq: 9, type: "brownfield.service.failed", payload: { projectId: "p1", message: "boom" } }, "s1");
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: RETRY_XRAY } });
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: RETRY_XRAY } });
    expect(calls.filter((call) => call.method === "brownfield.rescan")).toHaveLength(1);
  });

  it("progress is posted for indexing and test health, in words that say the checkout is not touched", async () => {
    const { flow, says } = setup({});
    await flow.onEvent({ seq: 1, type: "brownfield.index.started", payload: { projectId: "p1" } }, "s1");
    await flow.onEvent({ seq: 2, type: "brownfield.test_health.started", payload: { projectId: "p1" } }, "s1");
    expect(says.map((say) => say.text)).toEqual([
      "Indexing the code (read-only)…",
      "Measuring test health in an isolated copy, so your checkout is not touched…",
    ]);
  });

  it("a completed pass with no X-Ray section is treated as a failure with a retry, not as success", async () => {
    const { flow, created } = setup({ "snapshot.get": { sections: {} } });
    await flow.onEvent({ seq: 3, type: "brownfield.service.completed", payload: { projectId: "p1" } }, "s1");
    expect(created[0]?.metadata).toEqual({ kind: "ef.xray_retry" });
  });

  it("a progress card opens once when real work starts, and Cancel calls brownfield.cancel once with one line", async () => {
    const { flow, calls, says, created, forms } = setup({ "brownfield.cancel": { cancelled: true, projectId: "p1" } });
    await flow.onEvent({ seq: 1, type: "brownfield.service.started", payload: { projectId: "p1" } }, "s1");
    expect(created).toHaveLength(0);
    await flow.onEvent({ seq: 2, type: "brownfield.index.started", payload: { projectId: "p1" } }, "s1");
    await flow.onEvent({ seq: 3, type: "brownfield.test_health.started", payload: { projectId: "p1" } }, "s1");
    expect(created).toHaveLength(1);
    expect(created[0]?.metadata).toEqual({ kind: "ef.xray_progress" });

    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: CANCEL_XRAY } });
    // A second click on the same card is ignored by ActionForms.
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: CANCEL_XRAY } });
    // The daemon's cancelled event that follows must not repeat the line the answer already posted.
    await flow.onEvent({ seq: 4, type: "brownfield.service.cancelled", payload: { projectId: "p1" } }, "s1");

    expect(calls.filter((call) => call.method === "brownfield.cancel")).toHaveLength(1);
    expect(says.filter((say) => say.text.startsWith("X-Ray cancelled"))).toEqual([
      { sessionID: "s1", text: "X-Ray cancelled. Partial results were discarded." },
    ]);
  });

  it("Cancel reports 'nothing running' when brownfield.cancel answers cancelled: false", async () => {
    const { flow, calls, says, forms } = setup({ "brownfield.cancel": { cancelled: false, projectId: "p1" } });
    await flow.onEvent({ seq: 1, type: "brownfield.index.started", payload: { projectId: "p1" } }, "s1");
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: CANCEL_XRAY } });
    expect(calls.filter((call) => call.method === "brownfield.cancel")).toHaveLength(1);
    expect(says.at(-1)?.text).toBe("No X-Ray scan is currently running.");
  });

  it("Keep running leaves the scan alone, and an external cancel posts its line once", async () => {
    const { flow, calls, says, forms } = setup({});
    await flow.onEvent({ seq: 1, type: "brownfield.index.started", payload: { projectId: "p1" } }, "s1");
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { decision: KEEP_RUNNING_XRAY } });
    expect(calls.filter((call) => call.method === "brownfield.cancel")).toEqual([]);

    await flow.onEvent({ seq: 2, type: "brownfield.service.cancelled", payload: { projectId: "p1" } }, "s1");
    await flow.onEvent({ seq: 3, type: "brownfield.service.cancelled", payload: { projectId: "p1" } }, "s1");
    expect(says.filter((say) => say.text === "X-Ray cancelled. Nothing in your checkout changed.")).toHaveLength(1);
  });
});

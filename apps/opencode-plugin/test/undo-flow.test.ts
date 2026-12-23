import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import {
  CANCEL_PICK,
  KEEP_ACTION,
  NOTHING_TO_UNDO,
  UNDO_ACTION,
  UNDO_TOGETHER,
  UndoFlow,
  canUndo,
  confirmText,
  readPreview,
  undoableFeatures,
} from "../src/server/undo-flow.js";

/**
 * `/undo` (MUST 9a). The harnessd client is `FakeHarnessdClient`, a named double answering from a table and recording every
 * call. The daemon side (undo.list / undo.preview read the integrator's analyzer; undo.execute runs FeatureUndoEngine) is
 * covered by apps/daemon/tests/discovery/discovery-controls.test.ts (undo.list, undo.preview) and the integrator's own tests.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function FakeHarnessdClient(answers: Record<string, unknown | Error>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      const answer = answers[method] ?? {};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

const LISTING = {
  features: [
    { featureId: "f-cart", title: "Cart totals", mergeSha: "9f1c2aa0", nodeStatus: "active", undoable: true, reason: null },
    { featureId: "f-old", title: "Old login", mergeSha: "", nodeStatus: "superseded", undoable: false, reason: "already superseded" },
  ],
};

const PREVIEW = {
  featureId: "f-cart",
  title: "Cart totals",
  hardDependents: [],
  inFlight: false,
  plainEnglish: "Removes the cart totals feature.",
  filesToRemove: ["src/cart.ts", "src/cart-view.tsx"],
  routesToRemove: ["/cart"],
  testsToRemove: ["test/cart.test.ts"],
  sharedHelpers: ["src/money.ts"],
  sharedTables: [],
  transfers: [{ path: "src/format.ts", fromFeatureId: "f-cart", toFeatureId: "f-checkout" }],
  executionMode: "apply",
  externalEffects: [],
  dataOptions: ["keep_dormant"],
};

function setup(answers: Record<string, unknown | Error>) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const says: string[] = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async (_sessionID, text) => {
      says.push(text);
    },
  );
  const flow = new UndoFlow({
    client,
    forms,
    log: () => undefined,
    say: async (_sessionID, text) => {
      says.push(text);
    },
  });
  return { flow, calls, created, says, forms };
}

const reply = (formID: string, decision: string) => ({ type: "form.replied", formID, answer: { decision } });

describe("undoableFeatures and readPreview", () => {
  it("lists only features the daemon marks undoable", () => {
    expect(undoableFeatures(LISTING).map((feature) => feature.featureId)).toEqual(["f-cart"]);
    expect(undoableFeatures({})).toEqual([]);
  });

  it("reads a preview, and refuses an answer that is not one", () => {
    expect(readPreview({})).toBeNull();
    expect(readPreview(PREVIEW)?.transfers).toEqual([{ path: "src/format.ts", fromFeatureId: "f-cart", toFeatureId: "f-checkout" }]);
  });

  it("offers Undo only when nothing depends on the feature and no build task is working on it", () => {
    expect(canUndo(readPreview(PREVIEW)!)).toBe(true);
    expect(canUndo(readPreview({ ...PREVIEW, hardDependents: ["f-checkout"] })!)).toBe(false);
    expect(canUndo(readPreview({ ...PREVIEW, inFlight: true })!)).toBe(false);
  });

  it("the confirmation text names what goes and what stays because it is shared", () => {
    const text = confirmText(readPreview(PREVIEW)!);
    expect(text).toContain("Removes: files src/cart.ts, src/cart-view.tsx; routes /cart; tests test/cart.test.ts.");
    expect(text).toContain("Kept because other features still use them: src/money.ts.");
    expect(text).toContain("Handed to the feature that still needs them: src/format.ts (to f-checkout).");
  });
});

describe("/undo flow", () => {
  it("with nothing to undo, says so and opens no form", async () => {
    const { flow, calls, created } = setup({ "undo.list": { features: [LISTING.features[1]] } });
    expect(await flow.start("s1")).toBe(NOTHING_TO_UNDO);
    expect(created).toEqual([]);
    expect(calls.map((call) => call.method)).toEqual(["undo.list"]);
  });

  it("pick, then preview, then confirm: nothing is removed before the confirm form is answered", async () => {
    const { flow, calls, created, forms, says } = setup({ "undo.list": LISTING, "undo.preview": PREVIEW, "undo.execute": { ok: true, undone: true } });
    await flow.start("s1");
    expect(created[0]?.metadata).toEqual({ kind: "ef.undo_pick" });
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    expect(calls.map((call) => call.method)).toEqual(["undo.list", "undo.preview"]);
    expect(calls[1]?.params).toEqual({ featureId: "f-cart" });
    expect(created[1]?.metadata).toEqual({ kind: "ef.undo_confirm", featureId: "f-cart" });
    const options = (created[1]?.fields as Array<{ options: Array<{ value: string }> }>)[0]?.options ?? [];
    expect(options.map((option) => option.value)).toEqual([UNDO_ACTION, KEEP_ACTION]);
    expect(says).toEqual([]);
  });

  it("Keep it executes nothing", async () => {
    const { flow, calls, forms, says } = setup({ "undo.list": LISTING, "undo.preview": PREVIEW, "undo.execute": { ok: true, undone: true } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", KEEP_ACTION));
    expect(calls.map((call) => call.method)).not.toContain("undo.execute");
    expect(says.at(-1)).toBe("Kept Cart totals. Nothing was removed.");
  });

  it("confirming Undo executes once, with confirmed true, and reports what was removed and kept", async () => {
    const { flow, calls, forms, says } = setup({ "undo.list": LISTING, "undo.preview": PREVIEW, "undo.execute": { ok: true, undone: true } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_ACTION));
    const executes = calls.filter((call) => call.method === "undo.execute");
    expect(executes).toHaveLength(1);
    expect(executes[0]?.params).toEqual({ featureId: "f-cart", confirmed: true });
    expect(says.at(-1)).toBe("Undid Cart totals. Removed 2 files; kept 1 shared piece that other features use. Say /land to bring your folder up to date.");
  });

  it("a double click on Undo removes once", async () => {
    const { flow, calls, forms } = setup({ "undo.list": LISTING, "undo.preview": PREVIEW, "undo.execute": { ok: true, undone: true } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_ACTION));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_ACTION));
    expect(calls.filter((call) => call.method === "undo.execute")).toHaveLength(1);
  });

  it("a feature other features depend on is never offered for a plain Undo: only Undo together or Keep", async () => {
    const { flow, created, forms } = setup({ "undo.list": LISTING, "undo.preview": { ...PREVIEW, hardDependents: ["f-checkout"] } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    const options = (created[1]?.fields as Array<{ options: Array<{ value: string; label: string }> }>)[0]?.options ?? [];
    expect(options.map((option) => option.value)).toEqual([UNDO_TOGETHER, KEEP_ACTION]);
    expect(options[0]?.label).toBe("Undo together (2 features)");
  });

  it("Undo together sends includeDependents once and reports the features undone with it", async () => {
    const { flow, calls, forms, says } = setup({
      "undo.list": LISTING,
      "undo.preview": { ...PREVIEW, hardDependents: ["f-checkout"] },
      "undo.execute": { ok: true, undone: true },
    });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_TOGETHER));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_TOGETHER));
    const executes = calls.filter((call) => call.method === "undo.execute");
    expect(executes).toHaveLength(1);
    expect(executes[0]?.params).toEqual({ featureId: "f-cart", confirmed: true, includeDependents: true });
    expect(says.at(-1)).toBe("Undid Cart totals together with 1 feature that used it. Say /land to bring your folder up to date.");
  });

  it("a plain Undo sends no includeDependents", async () => {
    const { flow, calls, forms } = setup({ "undo.list": LISTING, "undo.preview": PREVIEW, "undo.execute": { ok: true, undone: true } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_ACTION));
    expect(calls.find((call) => call.method === "undo.execute")?.params).toEqual({ featureId: "f-cart", confirmed: true });
  });

  it("Undo together is not offered while a build task works on the feature", async () => {
    const { flow, created, forms } = setup({
      "undo.list": LISTING,
      "undo.preview": { ...PREVIEW, hardDependents: ["f-checkout"], inFlight: true },
    });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    const options = (created[1]?.fields as Array<{ options: Array<{ value: string }> }>)[0]?.options ?? [];
    expect(options.map((option) => option.value)).toEqual([KEEP_ACTION]);
  });

  it("a blocked Undo together is reported with the daemon's reason, and nothing is claimed as removed", async () => {
    const { flow, forms, says } = setup({
      "undo.list": LISTING,
      "undo.preview": { ...PREVIEW, hardDependents: ["f-checkout"] },
      "undo.execute": { ok: false, undone: false, reason: "Choose undo together or cancel undo" },
    });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_TOGETHER));
    expect(says.at(-1)).toBe("Undo did not run: Choose undo together or cancel undo. Nothing was removed.");
  });

  it("a feature with a build task working on it is not offered for Undo until the build pauses", async () => {
    const { flow, created, forms } = setup({ "undo.list": LISTING, "undo.preview": { ...PREVIEW, inFlight: true } });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    const options = (created[1]?.fields as Array<{ options: Array<{ value: string }> }>)[0]?.options ?? [];
    expect(options.map((option) => option.value)).toEqual([KEEP_ACTION]);
  });

  it("Cancel in the pick form changes nothing", async () => {
    const { flow, calls, forms, says } = setup({ "undo.list": LISTING });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", CANCEL_PICK));
    expect(calls.map((call) => call.method)).toEqual(["undo.list"]);
    expect(says).toEqual(["Nothing was undone."]);
  });

  it("a daemon refusal on execute is reported, and nothing is claimed as removed", async () => {
    const { flow, forms, says } = setup({
      "undo.list": LISTING,
      "undo.preview": PREVIEW,
      "undo.execute": { ok: false, undone: false, reason: "featureId is required for EF Undo" },
    });
    await flow.start("s1");
    await forms.onOpenCodeEvent(reply("form-1", "f-cart"));
    await forms.onOpenCodeEvent(reply("form-2", UNDO_ACTION));
    expect(says.at(-1)).toBe("Undo did not run: featureId is required for EF Undo. Nothing was removed.");
  });
});

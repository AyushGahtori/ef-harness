import { describe, expect, it } from "vitest";
import { layoutBanners, readStatus } from "../src/gui/view-model.js";

const stopped = (value: unknown) => readStatus({ connected: true, directory: "d", stopped: value })?.stopped ?? null;
const banners = (value: unknown) => layoutBanners({ backends: [], session: { gate: false, budget: undefined, stopped: stopped(value) }, now: 0 }).session;

describe("the Retry banner of a stopped run", () => {
  it("names the stage and the error and offers Retry", () => {
    const [item] = banners({ stage: "planning", error: "Tasks lack a requirement." });
    expect(item).toMatchObject({ action: "retry_run", title: "Planning stopped at planning" });
    expect(item?.detail).toContain("Tasks lack a requirement.");
  });

  it("offers the saved plan when the run was cut off at the preview", () => {
    expect(banners({ stage: "plan_preview", error: null })[0]).toMatchObject({ title: "Your plan is saved", action: "show_plan" });
  });

  it("shows nothing for a run that is not stopped", () => {
    expect(banners(null)).toEqual([]);
  });
});

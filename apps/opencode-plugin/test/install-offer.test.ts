import { describe, expect, it } from "vitest";
import { INSTALL_AND_TRY, LEAVE_IT, PlanForms, START_BUILD, START_WITHOUT_INSTALL } from "../src/server/forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";

// Launch blocker B3: the app's packages are installed only on a click that says so.

function fixture() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const created: Array<{ fields: Array<{ options: Array<{ value: string; description: string }> }> }> = [];
  const said: string[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "plan.get") return { planPreview: { available: true, approved: false, taskCount: 1 }, plan: { planId: "p" } };
      return method === "plan.approveStart" ? { approved: true } : { started: true };
    },
  } as unknown as HarnessdClient;
  const forms = new PlanForms(
    client,
    { create: async (input) => (created.push(input as never), { id: `form-${String(created.length)}` }) },
    async (_session, text) => void said.push(text),
    () => undefined,
    { openSettings: () => undefined },
  );
  const reply = (decision: string) => forms.onOpenCodeEvent({ type: "form.replied", properties: { formID: `form-${String(created.length)}`, answer: { decision } } } as never);
  const builds = () => calls.filter((call) => call.method === "build.start");
  return { forms, created, said, reply, builds };
}

describe("installing packages needs the person's yes", () => {
  it("Start build says what it downloads and runs, and passes install", async () => {
    const { forms, created, reply, builds } = fixture();
    await forms.offer("s");
    const start = created[0]!.fields[0]!.options.find((option) => option.value === START_BUILD)!;
    expect(start.description).toContain("install scripts off");
    expect(start.description).toContain("runs their code on this PC");
    await reply(START_BUILD);
    expect(builds()[0]!.params.crew).toBe("install");
  });

  it("Start without installing passes no install and says the app is not tried", async () => {
    const { forms, created, reply, builds } = fixture();
    await forms.offer("s");
    const without = created[0]!.fields[0]!.options.find((option) => option.value === START_WITHOUT_INSTALL)!;
    expect(without.description).toContain("not type checked or tried");
    await reply(START_WITHOUT_INSTALL);
    expect(builds()).toHaveLength(1);
    expect(builds()[0]!.params.crew).toBeUndefined();
  });

  it("after a build the card installs only on Install and try, once per build", async () => {
    const yes = fixture();
    await yes.forms.offerTry("s", 7);
    await yes.forms.offerTry("s", 7);
    expect(yes.created).toHaveLength(1);
    expect(yes.builds()).toHaveLength(0);
    await yes.reply(INSTALL_AND_TRY);
    expect(yes.builds().map((call) => call.params.crew)).toEqual(["install"]);

    const no = fixture();
    await no.forms.offerTry("s", 7);
    await no.reply(LEAVE_IT);
    expect(no.builds()).toHaveLength(0);
    expect(no.said.at(-1)).toContain("not been tried");
  });
});

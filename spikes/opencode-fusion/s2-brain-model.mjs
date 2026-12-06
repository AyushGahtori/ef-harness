// S2: Can a plugin provide `ef-harness/brain` via aisdk.hook("sdk"/"language") (or the http.request fallback),
// can the EF agent be the default agent, and can the turn end in a native `question` tool call that shows up
// as a pending form whose answers flow back into the next model request?
//
// Also covers S3 (synthetic items without waking the agent) and S7 (revert observability), because they need
// exactly the same running server. Run:  node s2-brain-model.mjs [language|http]
import { makeRecorder, startOpenCode, until, sleep } from "./lib/opencode-server.mjs";

const mode = process.argv[2] === "http" ? "http" : "language";
const spike = mode === "http" ? "S2-fallback-http" : "S2";
const rec = makeRecorder(spike);
const oc = await startOpenCode({ pluginMode: mode });
const providerID = mode === "http" ? "ef-http" : "ef-harness";

try {
  await until("plugin setup", () => oc.log().some((e) => e.kind === "setup.done"), {
    timeoutMs: 40_000,
  }).catch(() => undefined);
  // The plugin loads when the project location first opens: touch the location endpoint to force it.
  const location = await oc.api("GET", "/api/location");
  rec.note("location", location.json ?? location.text);
  await until("plugin setup", () => oc.log().some((e) => e.kind === "setup.done"), {
    timeoutMs: 40_000,
  });
  rec.check(
    "plugin loaded from .opencode/plugins/ in stock v2.4.5",
    true,
    oc.log().find((e) => e.kind === "setup"),
  );

  const agents = await oc.api("GET", "/api/agent");
  const agentList = agents.json?.data ?? agents.json;
  const efAgent = Array.isArray(agentList)
    ? agentList.find((a) => a.id === "ef-company")
    : undefined;
  rec.check(
    "EF agent registered with model pinned to the virtual provider",
    efAgent?.model?.providerID === providerID,
    efAgent,
  );
  rec.note(
    "agents",
    Array.isArray(agentList) ? agentList.map((a) => a.id) : agents.text.slice(0, 300),
  );

  const models = await oc.api("GET", "/api/model");
  const modelList = models.json?.data ?? models.json;
  const brain = Array.isArray(modelList)
    ? modelList.find((m) => m.providerID === providerID && m.id === "brain")
    : undefined;
  rec.check(
    "virtual model visible in OpenCode's model catalog",
    Boolean(brain),
    brain ? { id: brain.id, providerID: brain.providerID } : models.text.slice(0, 300),
  );

  const created = await oc.api("POST", "/api/session", { title: "spike" });
  const session = created.json?.data;
  rec.check("session created", created.status === 200 && session?.id, {
    status: created.status,
    agent: session?.agent,
  });
  rec.note(
    "session.agent as returned by create (default agent resolves lazily at run time)",
    session?.agent ?? null,
  );

  // ---- plain turn: streamed text from the virtual model
  const sid = session.id;
  const prompt1 = await oc.api("POST", `/api/session/${sid}/prompt`, { text: "hello brain" });
  rec.check("prompt accepted", prompt1.status === 200, prompt1.text.slice(0, 200));
  await waitIdle(oc, sid);
  const messages1 = await oc.api("GET", `/api/session/${sid}/message`);
  const dump1 = JSON.stringify(messages1.json);
  rec.check(
    "assistant text streamed from the virtual model (ECHO hello brain)",
    dump1.includes("ECHO hello brain"),
    dump1.slice(0, 400),
  );
  rec.check(
    "reasoning part streamed (progress shows as Thinking)",
    /Reviewing your requirements/.test(dump1),
  );
  const firstAssistant = (messages1.json?.data ?? []).find((m) => m.type === "assistant");
  rec.check(
    "EF agent is the DEFAULT agent: the first turn of a fresh session ran as ef-company on ef-harness/brain",
    firstAssistant?.agent === "ef-company" && firstAssistant?.model?.providerID === providerID,
    { agent: firstAssistant?.agent, model: firstAssistant?.model },
  );

  // ---- question turn: virtual model emits a `question` tool call
  const qCountBefore = oc
    .log()
    .filter((e) => e.kind === "brain.doStream" || e.kind === "http.request").length;
  const prompt2 = await oc.api("POST", `/api/session/${sid}/prompt`, { text: "QUESTION please" });
  rec.check("question prompt accepted", prompt2.status === 200, prompt2.text.slice(0, 200));
  const form = await until(
    "pending question form",
    async () => {
      const forms = await oc.api("GET", `/api/session/${sid}/form`);
      const list = forms.json?.data ?? [];
      return list.find(Boolean);
    },
    { timeoutMs: 30_000 },
  );
  rec.check("native question form is pending (rendered by desktop/TUI/web)", Boolean(form?.id), {
    id: form?.id,
    title: form?.title,
    metadata: form?.metadata,
  });
  const fields = form?.fields ?? [];
  rec.check(
    "form has two fields mapped from the two questions",
    fields.length === 2,
    fields.map((f) => ({
      key: f.key,
      type: f.type,
      title: f.title,
      options: f.options?.map((o) => o.value),
    })),
  );
  rec.check(
    "question 1 is single-select with a recommended option first",
    fields[0]?.type === "string" && /Recommended/.test(fields[0]?.options?.[0]?.label ?? ""),
    fields[0]?.options,
  );
  rec.check("question 2 is multiselect", fields[1]?.type === "multiselect", fields[1]?.type);
  rec.check(
    "free-text answer is automatic (custom:true)",
    fields.every((f) => f.custom === true),
    fields.map((f) => f.custom),
  );

  const reply = await oc.api("POST", `/api/session/${sid}/form/${form.id}/reply`, {
    answer: { q0: "Web (Recommended)", q1: ["Email", "Google"] },
  });
  rec.check("form reply accepted", reply.status === 204 || reply.status === 200, {
    status: reply.status,
    text: reply.text.slice(0, 200),
  });
  await waitIdle(oc, sid);
  const messages2 = await oc.api("GET", `/api/session/${sid}/message`);
  const dump2 = JSON.stringify(messages2.json);
  const afterAnswer = oc
    .log()
    .filter((e) => e.kind === "brain.doStream" || e.kind === "http.request");
  const toolResultCall = afterAnswer.find((e) => e.decision === "tool-result");
  rec.check(
    "next model request carried the question's answers back to the virtual model",
    Boolean(toolResultCall),
    toolResultCall,
  );
  rec.check(
    "answers are readable in the tool result the brain received",
    /Web \(Recommended\)/.test(dump2) && /Email/.test(dump2) && /Google/.test(dump2),
    dump2.slice(0, 600),
  );
  rec.check(
    "virtual model's follow-up text (ANSWERS-RECEIVED) reached the transcript",
    dump2.includes("ANSWERS-RECEIVED"),
  );
  rec.note("model calls during question exchange", afterAnswer.length - qCountBefore);

  // ---- dismissal behaviour: a cancelled form must end the turn without a model-visible error
  await oc.api("POST", `/api/session/${sid}/prompt`, { text: "QUESTION again" });
  const form2 = await until("second pending form", async () => {
    const forms = await oc.api("GET", `/api/session/${sid}/form`);
    return (forms.json?.data ?? []).find(Boolean);
  });
  const cancelled = await oc.api("DELETE", `/api/session/${sid}/form/${form2.id}`);
  rec.check(
    "question form can be dismissed",
    cancelled.status === 204 || cancelled.status === 200,
    cancelled.status,
  );
  await waitIdle(oc, sid);
  const afterCancel = oc
    .log()
    .filter((e) => e.kind === "brain.doStream" || e.kind === "http.request");
  await sleep(1500);
  const afterCancelSettled = oc
    .log()
    .filter((e) => e.kind === "brain.doStream" || e.kind === "http.request");
  const idleAfterCancel = (
    (await oc.api("GET", `/api/session/${sid}/message`)).json?.data ?? []
  ).find((m) => m.type === "idle");
  rec.check(
    "dismissed question ends the turn cleanly: no further model call after the dismissal",
    afterCancelSettled.length === afterCancel.length,
    { calls: afterCancelSettled.length - afterAnswer.length },
  );
  rec.note("newest idle marker after dismissal", idleAfterCancel);

  if (mode === "language") {
    // ---- S3: synthetic items without waking the agent
    const modelRequestsBefore = oc.log().filter((e) => e.kind === "model.request").length;
    const brainBefore = oc.log().filter((e) => e.kind === "brain.doStream").length;
    const synth = await oc.api("POST", "/api/rpc/ef-spike/synthetic", {
      input: { sessionID: sid, count: 10, resume: false },
    });
    rec.check(
      "plugin created 10 synthetic items through ctx.session.synthetic",
      synth.status === 200 && synth.json?.output?.ids?.length === 10,
      { status: synth.status, body: synth.text.slice(0, 300) },
    );
    await sleep(2500);
    const modelRequestsAfter = oc.log().filter((e) => e.kind === "model.request").length;
    const brainAfter = oc.log().filter((e) => e.kind === "brain.doStream").length;
    rec.check(
      "S3: zero new model requests while ten milestone items were added",
      modelRequestsAfter === modelRequestsBefore && brainAfter === brainBefore,
      { modelRequestsBefore, modelRequestsAfter, brainBefore, brainAfter },
    );
    const inbox = await oc.api("GET", `/api/session/${sid}/inbox`);
    const messages3 = await oc.api("GET", `/api/session/${sid}/message`);
    const inMessages = (JSON.stringify(messages3.json).match(/Milestone \d+/g) ?? []).length;
    const inInbox = (JSON.stringify(inbox.json).match(/Milestone \d+/g) ?? []).length;
    rec.note("S3: where the ten resume:false items live", {
      mentionsInTranscript: inMessages,
      mentionsInInbox: inInbox,
    });

    // ---- S3b: resume:true control, to prove the counter would have caught a wake
    const control = await oc.api("POST", "/api/rpc/ef-spike/synthetic", {
      input: { sessionID: sid, count: 1, resume: true },
    });
    await sleep(3000);
    const brainControl = oc.log().filter((e) => e.kind === "brain.doStream").length;
    rec.check(
      "S3 control: resume:true DOES start the agent (counter works)",
      brainControl > brainAfter,
      { brainAfter, brainControl, status: control.status },
    );
    const controlCall = oc
      .log()
      .filter((e) => e.kind === "brain.doStream")
      .at(-1);
    rec.note(
      "S3: what the brain sees when pending milestone items are delivered with the next run",
      controlCall,
    );
    const afterDelivery = JSON.stringify((await oc.api("GET", `/api/session/${sid}/message`)).json);
    rec.note(
      "S3: delivered milestones now visible in the transcript",
      (afterDelivery.match(/Milestone \d+/g) ?? []).length,
    );

    // ---- S7: can a plugin observe or veto session.revert.stage?
    const msgs = (messages3.json?.data ?? []).filter((m) => m.type === "user" || m.role === "user");
    const target = msgs[0]?.id ?? (messages3.json?.data ?? [])[0]?.id;
    const before = oc.log().length;
    const staged = await oc.api("POST", `/api/session/${sid}/revert/stage`, { messageID: target });
    await sleep(1500);
    const newLog = oc.log().slice(before);
    const revertEvents = newLog.filter((e) => e.kind === "event" && /revert/.test(e.type));
    const revertHooks = newLog.filter((e) => /^hook\./.test(e.kind));
    rec.note("S7: revert stage response", {
      status: staged.status,
      body: staged.text.slice(0, 300),
    });
    rec.check(
      "S7: revert is observable by a plugin as an event (after the fact)",
      revertEvents.length > 0,
      revertEvents,
    );
    rec.check(
      "S7: no plugin hook runs for revert (cannot veto without a fork hook)",
      revertHooks.length === 0,
      revertHooks,
    );
  }
} catch (error) {
  rec.check("spike ran to completion", false, String(error?.stack ?? error));
} finally {
  const result = rec.finish({
    mode,
    opencode: "v2.4.5 stock",
    serverTail: oc.serverLog().split("\n").slice(-15),
  });
  await oc.stop();
  console.log(`\n${spike} verdict: ${result.verdict}`);
  process.exitCode = result.verdict === "pass" ? 0 : 1;
}

async function waitIdle(oc, sid, timeoutMs = 30_000) {
  await sleep(300);
  await until(
    "session idle",
    async () => {
      const active = await oc.api("GET", "/api/session/active");
      const ids = JSON.stringify(active.json ?? "");
      return !ids.includes(sid);
    },
    { timeoutMs },
  );
}

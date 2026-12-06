import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { describePlan, readPlanSummary, startBuild } from "./plan-flow.js";

export const START_BUILD = "Start build";
export const REVIEW_PLAN = "Review plan first";
export const CHANGE_SOMETHING = "Change something";
export const RETRY_PLANNING = "Retry planning";
export const LEAVE_IT = "Leave it for now";

export interface FormApi {
  create(input: Record<string, unknown>): Promise<unknown>;
}
export interface Say {
  (sessionID: string, text: string): Promise<void>;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Finds the first string stored under `key` anywhere inside a (small) event body. */
function deepFind(value: unknown, key: string, depth = 0): unknown {
  if (depth > 5 || !value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (key in record) return record[key];
  for (const child of Object.values(record)) {
    const found = deepFind(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Out-of-band prompts: harnessd raises them without a user message, so the plugin creates an OpenCode Form
 * (`session.form.create`) and acts on the reply when OpenCode reports `form.replied`.
 * First form: "Start build?" when the plan preview is ready (plan section 5, D3).
 */
export class PlanForms {
  private readonly open = new Map<string, { sessionID: string; planId: string | undefined; kind: "plan" | "retry" }>();
  private offeredFor = new Set<string>();

  constructor(
    private readonly client: HarnessdClient,
    private readonly forms: FormApi,
    private readonly say: Say,
    private readonly log: PluginLog,
  ) {}

  /** Offer the plan in `sessionID` once per plan id; returns the form id when one was created. */
  async offer(sessionID: string, planIdHint?: string): Promise<string | undefined> {
    const plan = readPlanSummary(await this.client.call("plan.get", {}, { timeoutMs: 120_000 }));
    if (!plan.available || plan.approved) return undefined;
    const planId = plan.planId ?? planIdHint ?? "plan";
    const key = `${sessionID}:${planId}`;
    if (this.offeredFor.has(key)) return undefined;
    this.offeredFor.add(key);
    const form = rec(
      await this.forms.create({
        sessionID,
        title: "Start build?",
        metadata: { kind: "ef.plan", planId },
        fields: [
          {
            key: "decision",
            type: "string",
            title: describePlan(plan),
            description: plan.message ?? "The first build waits until you press Start build.",
            required: true,
            default: START_BUILD,
            custom: false,
            options: [
              { value: START_BUILD, label: START_BUILD, description: "Approve the plan and begin" },
              { value: REVIEW_PLAN, label: REVIEW_PLAN, description: "Show me the plan summary here" },
              { value: CHANGE_SOMETHING, label: CHANGE_SOMETHING, description: "I want to change something before building" },
            ],
          },
        ],
      }),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.open.set(formID, { sessionID, planId: plan.planId, kind: "plan" });
    this.log("form.plan_offered", { sessionID, formID, planId });
    return formID;
  }

  /** `pipeline.failed`: planning stopped. Offer a retry (`plan.retry`), once per failure event. */
  async offerRetry(sessionID: string, seq: number, message: string): Promise<string | undefined> {
    const key = `${sessionID}:retry:${seq}`;
    if (this.offeredFor.has(key)) return undefined;
    this.offeredFor.add(key);
    const form = rec(
      await this.forms.create({
        sessionID,
        title: "Planning stopped",
        metadata: { kind: "ef.plan_retry" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: message.slice(0, 200),
            description: "Planning stopped before a plan was ready. Your answers are saved.",
            required: true,
            default: RETRY_PLANNING,
            custom: false,
            options: [
              { value: RETRY_PLANNING, label: RETRY_PLANNING, description: "Run the planning stages again" },
              { value: LEAVE_IT, label: LEAVE_IT, description: "I'll look at it later" },
            ],
          },
        ],
      }),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.open.set(formID, { sessionID, planId: undefined, kind: "retry" });
    this.log("form.retry_offered", { sessionID, formID, seq });
    return formID;
  }

  /** Feed every OpenCode event here; only `form.replied` for a form we created does anything. */
  async onOpenCodeEvent(event: unknown): Promise<void> {
    const body = rec(event);
    if (body.type !== "form.replied") return;
    const formID = String(deepFind(body, "formID") ?? deepFind(body, "id") ?? "");
    const pending = this.open.get(formID);
    if (!pending) return;
    this.open.delete(formID);
    const answer = rec(deepFind(body, "answer") ?? deepFind(body, "values"));
    const decision = String(answer.decision ?? "");
    this.log("form.plan_replied", { formID, decision, kind: pending.kind });
    if (pending.kind === "retry") {
      if (decision === RETRY_PLANNING) {
        const result = rec(await this.client.call("plan.retry", { wait: false }, { timeoutMs: 120_000 }));
        await this.say(pending.sessionID, result.triggered === false ? "Planning could not be restarted yet." : "Planning restarted. I'll post progress here.");
      } else {
        await this.say(pending.sessionID, "Okay. Say /plan or tell me when you want to try planning again.");
      }
    } else if (decision === START_BUILD) {
      const result = await startBuild(this.client).catch((error: unknown) => ({
        started: false,
        message: `Could not start the build: ${error instanceof Error ? error.message : String(error)}`,
      }));
      await this.say(pending.sessionID, result.message);
    } else if (decision === REVIEW_PLAN) {
      const plan = readPlanSummary(await this.client.call("plan.get", {}, { timeoutMs: 120_000 }));
      this.offeredFor.delete(`${pending.sessionID}:${pending.planId ?? "plan"}`);
      await this.say(pending.sessionID, `${describePlan(plan)} Say what to change, or run /build when you are happy with it.`);
    } else {
      await this.say(pending.sessionID, "Tell me what you'd like to change and I'll take it from there. Run /build when you're ready to start.");
    }
  }
}

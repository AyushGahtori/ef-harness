import { readFormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { CHANGE_MODEL_LABEL, leaveOutLabel, namedFeatures, runPlanChoice } from "./plan-choices.js";
import { isPlanOnlyProject } from "./discovery-notes.js";
import { BUILD_LATER, PLAN_ONLY_TEXT } from "../gui/view-model.js";
import { describePlan, readPlanSummary, retryPlanning, startBuild, type StartResult } from "./plan-flow.js";
import { plainFailure } from "./reason-text.js";

export const START_BUILD = "Start build";
export const RAISE_AND_START = "Raise cap and start";
export const REVIEW_PLAN = "Review plan first";
export const CHANGE_SOMETHING = "Change something";
export const START_WITHOUT_INSTALL = "Start without installing";
export const INSTALL_AND_TRY = "Install and try the app";
export const RETRY_PLANNING = "Retry planning";
export const LEAVE_IT = "Leave it for now";
export const ADD_BUDGET = "Add budget";
export const SWITCH_MODEL = "Switch model";
export const WAIT_FOR_RESET = "Wait for reset";
/** The amounts "Add budget" offers. The form also takes a custom amount (see parseUsdAmount). */
export const BUDGET_AMOUNT_OPTIONS = ["5", "20", "50"] as const;
export const DEFAULT_BUDGET_AMOUNT = "5";
/** The most one budget can be, in micro-USD: the daemon's guard (MAX_BUDGET_CAP_MICRO_USD). */
const MAX_AMOUNT_MICRO_USD = 1_000_000_000_000;

/**
 * Reads a dollar amount the user typed or picked: "20", "$20", "12.50", "1,000". It must be positive, finite, and have
 * at most two decimals. Returns micro-USD (an integer), or null when the input is not an amount we accept.
 */
export function parseUsdAmount(input: unknown): number | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const text = String(input).trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  const micro = cents * 10_000;
  return micro <= MAX_AMOUNT_MICRO_USD ? micro : null;
}

export interface FormApi {
  create(input: Record<string, unknown>): Promise<unknown>;
}
export interface Say {
  (sessionID: string, text: string): Promise<void>;
}
export interface FormActions {
  /** Opens the EF Harness settings page (the model choice). */
  openSettings(): void;
}

const usd = (microUsd: number): string => `$${(microUsd / 1_000_000).toFixed(2)}`;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Finds the first string stored under `key` anywhere inside a (small) event body. */
/** How long a posted plan form counts as open for the Resume click (B8): a form nobody answered stops blocking after this. */
export const PLAN_FORM_OPEN_MS = 10 * 60_000;

/** The result of the Resume click: a new form was posted, or the one already in the chat is shown again (B8). */
export interface PlanShown {
  readonly formID: string;
  readonly shown: "posted" | "already";
}

/**
 * Out-of-band prompts: harnessd raises them without a user message, so the plugin creates an OpenCode Form
 * (`session.form.create`) and acts on the reply when OpenCode reports `form.replied`.
 * First form: "Start build?" when the plan preview is ready (plan section 5, D3).
 */
export class PlanForms {
  private readonly open = new Map<
    string,
    {
      sessionID: string;
      planId: string | undefined;
      kind: "plan" | "retry" | "park" | "try";
      projectId?: string | null;
      /** The retry card's "Leave out" options, label to feature id. */
      leaveOut?: ReadonlyMap<string, string>;
    }
  >();
  private offeredFor = new Set<string>();
  /** The park each session was last offered: one form per park, offered again only after the budget is unparked. */
  private readonly parkOffered = new Map<string, string>();

  constructor(
    private readonly client: HarnessdClient,
    private readonly forms: FormApi,
    private readonly say: Say,
    private readonly log: PluginLog,
    private readonly actions: FormActions = { openSettings: () => undefined },
  ) {}

  /**
   * The project is parked for budget: offer "Add budget / Switch model / Wait for reset" once for this park. Returns
   * the form id when one was created.
   */
  async offerPark(
    sessionID: string,
    park: {
      readonly reason: "project_budget" | "daily_spend";
      readonly usdSpent: number;
      readonly usdLimit: number | null;
      readonly projectId?: string | null;
    },
  ): Promise<string | undefined> {
    const key = `${sessionID}:${park.reason}`;
    if (this.parkOffered.get(sessionID) === key) return undefined;
    this.parkOffered.set(sessionID, key);
    const limit = park.usdLimit === null ? "no limit" : `${usd(park.usdLimit * 1_000_000)} limit`;
    const reason = park.reason === "daily_spend" ? "The daily spend cap is reached. It resets at midnight UTC." : `${usd(park.usdSpent * 1_000_000)} spent, ${limit}.`;
    const form = rec(
      await this.forms.create({
        sessionID,
        title: "Parked: budget",
        metadata: { kind: "ef.park", reason: park.reason },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Builds are parked for budget",
            description: `${reason} Choose what to do next.`,
            required: true,
            default: WAIT_FOR_RESET,
            custom: false,
            options: [
              { value: ADD_BUDGET, label: ADD_BUDGET, description: "Raise the budget by the amount below and keep going" },
              { value: SWITCH_MODEL, label: SWITCH_MODEL, description: "Pick a cheaper model under System, Models & Budget" },
              {
                value: WAIT_FOR_RESET,
                label: WAIT_FOR_RESET,
                description: "Pause this project's builds. Other projects keep building.",
              },
            ],
          },
          {
            key: "amount",
            type: "string",
            title: "Amount to add (USD), used with Add budget",
            description: "Pick an amount or type your own: a positive number with at most two decimals, like 12.50.",
            required: false,
            default: DEFAULT_BUDGET_AMOUNT,
            custom: true,
            options: BUDGET_AMOUNT_OPTIONS.map((amount) => ({ value: amount, label: `$${amount}`, description: `Add $${amount}` })),
          },
        ],
      }),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.open.set(formID, { sessionID, planId: undefined, kind: "park", projectId: park.projectId ?? null });
    this.log("form.park_offered", { sessionID, formID, reason: park.reason });
    return formID;
  }

  /** The budget is no longer parked: the next park is a new one and gets its own form. */
  clearPark(sessionID: string): void {
    this.parkOffered.delete(sessionID);
  }

  private async answerPark(sessionID: string, decision: string, answer: Record<string, unknown>, projectId: string | null): Promise<void> {
    if (decision === ADD_BUDGET) {
      const amount = parseUsdAmount(answer.amount);
      if (amount === null) {
        await this.say(sessionID, "Enter a positive amount with at most two decimals, like 20 or 12.50. The budget is unchanged.");
        return;
      }
      const before = rec(await this.client.call("budget.status", {}, { timeoutMs: 10_000 }));
      // The reason decides which cap is parked: a daily spend cap raises the daily cap, a project budget raises the project cap.
      if (before.parkedReason === "daily_spend") {
        const daily = typeof before.dailyCapMicroUsd === "number" ? before.dailyCapMicroUsd : 0;
        if (daily <= 0) {
          await this.say(sessionID, "There is no daily spend cap to raise. The budget is unchanged.");
          return;
        }
        const next = daily + amount;
        await this.client.call("budget.setDailyCap", { capMicroUsd: next }, { timeoutMs: 10_000 });
        await this.say(sessionID, `Daily spend cap raised from ${usd(daily)} to ${usd(next)}. Say /build to continue the build, or /retry if the plan had stopped.`);
        return;
      }
      const cap = typeof before.capMicroUsd === "number" ? before.capMicroUsd : 0;
      if (cap <= 0) {
        await this.say(sessionID, "This project has no budget limit, so there is nothing to raise.");
        return;
      }
      const next = cap + amount;
      await this.client.call("budget.setCap", { capMicroUsd: next }, { timeoutMs: 10_000 });
      await this.say(sessionID, `Budget raised from ${usd(cap)} to ${usd(next)}. Say /build to continue the build, or /retry if the plan had stopped.`);
      return;
    }
    if (decision === SWITCH_MODEL) {
      // Reads the current team from harnessd so the reply names what is in use, then opens the settings page.
      const roles = rec(await this.client.call("models.roles.get", {}, { timeoutMs: 10_000 })).roles;
      const team = roles && typeof roles === "object" ? Object.entries(roles as Record<string, unknown>).filter(([, model]) => typeof model === "string") : [];
      const inUse = team.length > 0 ? `Current team: ${team.map(([role, model]) => `${role} ${String(model)}`).join(", ")}. ` : "No role has a model chosen yet. ";
      this.actions.openSettings();
      await this.say(sessionID, `${inUse}Pick a cheaper model for each role under System, Models & Budget, then tell me to continue.`);
      return;
    }
    // Wait for reset: pause this project's builds only. Other projects keep building.
    if (projectId === null) {
      await this.say(sessionID, "I could not tell which project to pause, so nothing changed.");
      return;
    }
    await this.client.call("build.pauseProject", { projectId }, { timeoutMs: 10_000 });
    const status = rec(await this.client.call("budget.status", {}, { timeoutMs: 10_000 }));
    // The daemon has no reset event, so a paused project does not resume by itself: the user says /resume.
    const resets =
      typeof status.resetsAt === "string" && status.parkedReason === "daily_spend"
        ? `The daily spend cap resets at ${status.resetsAt}.`
        : "The project budget has no automatic reset; add budget to continue.";
    await this.say(
      sessionID,
      `Builds in this project are paused and will not spend while parked. Other projects keep building. ${resets} Say /resume when the budget is back.`,
    );
  }

  /** Sessions whose plan form is being posted right now: a second click joins that post instead of making another (B8). */
  private readonly showing = new Map<string, Promise<PlanShown | undefined>>();

  /**
   * The Resume click (B8): shows the saved plan's form in `sessionID`. One form per session while one is open: a click
   * that finds an open plan form (or a post still in flight) posts nothing and answers `already`.
   */
  async showPlan(sessionID: string): Promise<PlanShown | undefined> {
    const pending = this.showing.get(sessionID);
    if (pending) {
      const joined = await pending;
      return joined ? { formID: joined.formID, shown: "already" } : undefined;
    }
    const open = this.openPlanFormFor(sessionID);
    if (open) return { formID: open, shown: "already" };
    const posting = this.offer(sessionID, undefined, true).then((formID): PlanShown | undefined =>
      formID ? { formID, shown: "posted" } : undefined,
    );
    this.showing.set(sessionID, posting);
    try {
      return await posting;
    } finally {
      this.showing.delete(sessionID);
    }
  }

  /** The plan form of `sessionID` still open. A form older than PLAN_FORM_OPEN_MS is treated as closed (dismissed, unanswered). */
  private openPlanFormFor(sessionID: string): string | undefined {
    const now = Date.now();
    for (const [formID, entry] of this.open) {
      if (entry.kind !== "plan" || entry.sessionID !== sessionID) continue;
      const postedAt = this.planFormPostedAt.get(formID) ?? 0;
      if (now - postedAt < PLAN_FORM_OPEN_MS) return formID;
    }
    return undefined;
  }

  /** When each plan form was posted, for the open-form window above. */
  private readonly planFormPostedAt = new Map<string, number>();

  /** Offer the plan in `sessionID` once per plan id; returns the form id when one was created. */
  async offer(sessionID: string, planIdHint?: string, again = false): Promise<string | undefined> {
    const plan = readPlanSummary(await this.client.call("plan.get", {}, { timeoutMs: 120_000 }));
    if (!plan.available || plan.approved) return undefined;
    const planId = plan.planId ?? planIdHint ?? "plan";
    const key = `${sessionID}:${planId}`;
    // `again` is a click asking for it: show it even when it was already offered.
    if (this.offeredFor.has(key) && !again) return undefined;
    this.offeredFor.add(key);
    const planOnly = await isPlanOnlyProject(this.client);
    // Choosing a start option is the developer's yes to this, so the words are on the option itself. Installing runs
    // third-party code when the app is started, so there is a way to start without it.
    const packages = ". EF downloads the app's packages (install scripts off), then type checks and starts the app, which runs their code on this PC with your Windows account's rights, not in a sandbox";
    const internet = plan.networkOpen ? ". Build commands will be able to use the internet: no sandbox here can block it" : "";
    const form = rec(
      await this.forms.create({
        sessionID,
        title: planOnly ? PLAN_ONLY_TEXT : "Start build?",
        metadata: { kind: "ef.plan", planId },
        fields: [
          {
            key: "decision",
            type: "string",
            title: describePlan(plan, planOnly),
            description: planOnly ? `Read the plan, or ask for changes. Choose ${BUILD_LATER} when you want the app.` : (plan.message ?? "The first build waits until you press Start build."),
            required: true,
            // Plan only: nothing that builds is preselected.
            default: planOnly ? REVIEW_PLAN : plan.raiseCapTo === undefined ? START_BUILD : RAISE_AND_START,
            custom: false,
            options: [
              ...(plan.raiseCapTo === undefined
                ? []
                : [{ value: RAISE_AND_START, label: planOnly ? `Raise cap to $${plan.raiseCapTo}. ${BUILD_LATER}` : `Raise cap to $${plan.raiseCapTo} and start build`, description: `Lets this project spend up to $${plan.raiseCapTo}, then begins${packages}${internet}` }]),
              {
                value: START_BUILD,
                label: planOnly ? BUILD_LATER : START_BUILD,
                description: `${plan.raiseCapTo === undefined ? "Approve the plan and begin" : "Begin with the current cap; it may stop part-way"}${packages}${internet}`,
              },
              {
                value: START_WITHOUT_INSTALL,
                label: START_WITHOUT_INSTALL,
                description: `Build only. No packages are downloaded, so the app is not type checked or tried${internet}`,
              },
              { value: REVIEW_PLAN, label: REVIEW_PLAN, description: "Show me the plan summary here" },
              { value: CHANGE_SOMETHING, label: CHANGE_SOMETHING, description: "I want to change something before building" },
            ],
          },
        ],
      }),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) {
      this.open.set(formID, { sessionID, planId: plan.planId, kind: "plan" });
      this.planFormPostedAt.set(formID, Date.now());
    }
    this.log("form.plan_offered", { sessionID, formID, planId });
    return formID;
  }

  /** What the start options say they do: raise the cap, allow the internet where it cannot be blocked, then start. */
  private async startFromCard(raise: boolean, install: boolean): Promise<StartResult> {
    const plan = readPlanSummary(await this.client.call("plan.get", {}, { timeoutMs: 120_000 }));
    if (raise && plan.raiseCapTo !== undefined) {
      await this.client.call("budget.setCap", { capMicroUsd: plan.raiseCapTo * 1_000_000 }, { timeoutMs: 10_000 });
    }
    if (plan.networkOpen) await this.client.call("project.setSandboxOptIn", { allowNetwork: true }, { timeoutMs: 120_000 });
    return startBuild(this.client, install ? "install" : "");
  }

  /** The build ended without the app's packages: offer to install them, then check and start the app. Once per build. */
  async offerTry(sessionID: string, seq: number): Promise<string | undefined> {
    const key = `${sessionID}:try:${seq}`;
    if (this.offeredFor.has(key)) return undefined;
    this.offeredFor.add(key);
    const what = "EF has not installed the app's packages, so it has not type checked or started the app. Installing downloads them from the internet (install scripts off); starting the app then runs their code on this PC.";
    const form = rec(
      await this.forms.create({
        sessionID,
        title: "Try the app?",
        metadata: { kind: "ef.try" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Try the app?",
            description: what,
            required: true,
            default: LEAVE_IT,
            custom: false,
            options: [
              { value: INSTALL_AND_TRY, label: INSTALL_AND_TRY, description: "Install the packages, type check, start the app and run the final check again" },
              { value: LEAVE_IT, label: LEAVE_IT, description: "Nothing is downloaded or started" },
            ],
          },
        ],
      }),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.open.set(formID, { sessionID, planId: undefined, kind: "try" });
    this.log("form.try_offered", { sessionID, formID });
    return formID;
  }

  /** `build.start` on a finished plan writes the lockfile and runs the final check, this time with the packages. */
  private async installAndTry(): Promise<string> {
    const started = rec(
      await this.client.call("build.start", { wait: false, crew: "install" }, { opId: `try-${Date.now().toString(36)}`, timeoutMs: 120_000 }),
    );
    return started.started === true
      ? "Installing the packages, then checking and starting the app. I'll post progress here."
      : "The check did not start. Run /build install to try again.";
  }

  /** `pipeline.failed`: planning stopped. Offer a retry (`plan.retry`), once per failure event. */
  async offerRetry(sessionID: string, seq: number, message: string): Promise<string | undefined> {
    const key = `${sessionID}:retry:${seq}`;
    if (this.offeredFor.has(key)) return undefined;
    this.offeredFor.add(key);
    const features = await namedFeatures(this.client, message);
    let created: unknown;
    try {
      created = await this.forms.create({
        sessionID,
        title: "Planning stopped",
        metadata: { kind: "ef.plan_retry" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: message.slice(0, 200),
            // The reason is what the person needs to decide whether trying again is any use.
            description: `Planning stopped before a plan was ready: ${message.slice(0, 200)}\n\nYour answers are saved.`,
            required: true,
            default: RETRY_PLANNING,
            custom: false,
            options: [
              { value: RETRY_PLANNING, label: RETRY_PLANNING, description: "Run the planning stages again" },
              { value: CHANGE_MODEL_LABEL, label: CHANGE_MODEL_LABEL, description: "Run them again on another connection you set up" },
              ...features.map((feature) => ({
                value: leaveOutLabel(feature.title),
                label: leaveOutLabel(feature.title),
                description: "Plan the app without this feature",
              })),
              { value: LEAVE_IT, label: LEAVE_IT, description: "I'll look at it later" },
            ],
          },
        ],
      });
    } catch (error) {
      // A form that cannot be shown must not leave the person without a way forward: say how to retry in plain chat.
      this.log("form.retry_offer_failed", { sessionID, seq, error: String(error) });
      await this.say(sessionID, "Planning stopped, and I could not show a Retry button. Say /retry to run it again from where it stopped.");
      return undefined;
    }
    const form = rec(created);
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (!formID) {
      this.log("form.retry_offer_failed", { sessionID, seq, error: "the form came back without an id" });
      await this.say(sessionID, "Planning stopped. Say /retry to run it again from where it stopped.");
      return undefined;
    }
    const leaveOut = new Map(features.map((feature) => [leaveOutLabel(feature.title), feature.id]));
    if (formID) this.open.set(formID, { sessionID, planId: undefined, kind: "retry", leaveOut });
    this.log("form.retry_offered", { sessionID, formID, seq });
    return formID;
  }

  /** Feed every OpenCode event here; only `form.replied` for a form we created does anything. */
  async onOpenCodeEvent(event: unknown): Promise<void> {
    const reply = readFormReply(event);
    if (!reply) return;
    const { formID } = reply;
    const pending = this.open.get(formID);
    if (!pending) return;
    this.open.delete(formID);
    this.planFormPostedAt.delete(formID);
    const answer = reply.answer;
    const decision = String(answer.decision ?? "");
    this.log("form.plan_replied", { formID, decision, kind: pending.kind });
    if (pending.kind === "park") {
      await this.answerPark(pending.sessionID, decision, answer, pending.projectId ?? null).catch(async (error: unknown) => {
        await this.say(pending.sessionID, `That did not go through: ${plainFailure(error)}`);
      });
      return;
    }
    if (pending.kind === "try") {
      if (decision !== INSTALL_AND_TRY) {
        await this.say(pending.sessionID, "Okay. Nothing was installed, so the app has not been tried. Run /build install when you want to.");
        return;
      }
      const text = await this.installAndTry().catch((error: unknown) => `Could not try the app: ${plainFailure(error)}`);
      await this.say(pending.sessionID, text);
    } else if (pending.kind === "retry") {
      const featureId = pending.leaveOut?.get(decision);
      if (decision === CHANGE_MODEL_LABEL || featureId !== undefined) {
        const choice = featureId === undefined ? { method: "plan.changeModel" as const } : { method: "plan.leaveOutFeature" as const, featureId };
        await this.say(pending.sessionID, await runPlanChoice(this.client, choice));
      } else if (decision === RETRY_PLANNING) {
        await this.say(pending.sessionID, (await retryPlanning(this.client)).message);
      } else {
        await this.say(pending.sessionID, "Okay. Say /plan or tell me when you want to try planning again.");
      }
    } else if (decision === START_BUILD || decision === RAISE_AND_START || decision === START_WITHOUT_INSTALL) {
      const result = await this.startFromCard(decision === RAISE_AND_START, decision !== START_WITHOUT_INSTALL).catch((error: unknown) => ({
        started: false,
        message: `Could not start the build: ${plainFailure(error)}`,
      }));
      await this.say(pending.sessionID, result.message);
    } else if (decision === REVIEW_PLAN) {
      const plan = readPlanSummary(await this.client.call("plan.get", {}, { timeoutMs: 120_000 }));
      this.offeredFor.delete(`${pending.sessionID}:${pending.planId ?? "plan"}`);
      await this.say(pending.sessionID, `${describePlan(plan, await isPlanOnlyProject(this.client))} Say what to change, or run /build when you are happy with it.`);
    } else {
      await this.say(pending.sessionID, "Tell me what you'd like to change and I'll take it from there. Run /build when you're ready to start.");
    }
  }
}

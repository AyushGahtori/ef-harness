/**
 * The end of a build. A live `build.completed` opens the "Your app is ready" card: put the build in the folder, run it in
 * Preview, both, or neither. `/land` and `/run` do the same two things later. Nothing changes in the folder without a
 * click here or the `/land` command. A build event replayed after a reconnect is history: it opens no card.
 */
import path from "node:path";
import type { ActionForms, FormOptionSpec, FormReply } from "./action-forms.js";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { planTitles } from "./plan-titles.js";
import { reasonSentence } from "./reason-text.js";

export const LAND_AND_RUN = "land_and_run";
export const LAND_ONLY = "land_only";
export const RUN_ONLY = "run_only";
export const KEEP_BRANCH = "keep_branch";

export const NOTHING_TO_LAND = "Your folder already has the latest build.";
export const NOTHING_BUILT = "Nothing has been built yet, so there is nothing to put in your folder.";
export const KEPT = "Nothing in your folder changed. The build is on the harness/integration branch: say /land to bring it in, or /run to try it first.";
export const STARTING = "Starting your app. The first run installs its packages (from the internet, with install scripts off), which can take a few minutes.";

/** Long enough for a first package install and a first compile. */
const RUN_TIMEOUT_MS = 16 * 60_000;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const count = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? "" : "s"}`;

export interface ReadyLandHost {
  readonly client: HarnessdClient;
  readonly forms: ActionForms;
  readonly log: PluginLog;
  /** This window's folder. */
  readonly directory: string;
  say(sessionID: string, text: string): Promise<void>;
  sessions(): readonly string[];
  accepts(event: HarnessdEvent): boolean;
  openPanel(panel: "preview", sessionID: string): Promise<void> | void;
}

export interface BuildSummary {
  readonly status: string;
  readonly accepted: number;
  readonly failed: readonly string[];
  readonly notIncluded: readonly string[];
  readonly audit: string;
  readonly spentUsd: number | null;
  readonly canRun: boolean;
  /** The command that starts the app for the person, outside Preview; "" when there is none. */
  readonly useCommand?: string;
  /** What the browser check saw, or why it did not look; "" for a project with no screen. */
  readonly screens: string;
  /** Where the browser check kept its pictures, or "". */
  readonly screenshotFolder: string;
  /** What happened when each feature was used: tested, failed, not tested. "" when the plan has no features. */
  readonly behaviour?: string;
  /** The app's packages were never installed, or it was never started: the card must not sound finished. */
  readonly notTried: boolean;
  /** It started, or could have, and yet not one feature was used. */
  readonly noFeatureTried?: boolean;
}

export function readBuildSummary(
  payload: unknown,
  failures: ReadonlyMap<string, string> = new Map(),
  titles: ReadonlyMap<string, string> = new Map(),
): BuildSummary {
  const body = rec(payload);
  const audit = rec(body.finalAudit);
  const blocking = typeof audit.blockingFindingCount === "number" ? audit.blockingFindingCount : 0;
  const layer = rec(audit.layerB);
  const uninstalled = body.needsInstall === true || (layer.skipped === true && layer.reason !== "non-UI project");
  const report = rec(body.behaviour);
  const listed = (value: unknown) => (Array.isArray(value) ? value.map(rec) : []);
  const untried = listed(report.notTested).map((row) => String(row.title));
  const noFeatureTried = !uninstalled && untried.length > 0 && listed(report.tested).length + listed(report.failed).length === 0;
  const notTried = uninstalled || noFeatureTried;
  const contractOnly = Number(report.contractOnlyTasks) || 0;
  // "Passed" is said only when there is nothing to add to it.
  const open = [
    ...(strings(audit.notChecked).length > 0 ? [`not checked: ${strings(audit.notChecked).join(", ")}`] : []),
    ...(strings(audit.smallProblems).length > 0 ? [`small problems found and not fixed: ${strings(audit.smallProblems).join(" | ")}`] : []),
    ...(untried.length > 0 ? [`not tried: ${untried.slice(0, 12).join(", ")}${untried.length > 12 ? `, and ${String(untried.length - 12)} more` : ""}`] : []),
    ...(contractOnly > 0 ? [`${count(contractOnly, "task")} only checked for being there`] : []),
  ];
  const titled = (id: string): string => titles.get(id) ?? id;
  return {
    notTried,
    noFeatureTried,
    status: typeof body.status === "string" ? body.status : "completed",
    accepted: strings(body.acceptedTaskIds).length,
    failed: strings(body.failedTaskIds).map((id) => {
      const reason = failures.get(id);
      return reason ? `${titled(id)}: ${reasonSentence(reason).replace(/\.$/, "")}` : titled(id);
    }),
    notIncluded: Object.keys(rec(body.unlandedFeatures)).map(titled),
    audit:
      audit.ran !== true
        ? "Final check: did not run."
        : blocking > 0
          ? `Final check: ${count(blocking, "serious problem")} found.`
          : notTried
            ? "Final check of the code: no serious problems found."
            : open.length > 0
              ? `Final check: nothing wrong found, but ${open.join("; ")}.`
              : "Final check: passed.",
    spentUsd: typeof body.totalSpentUsd === "number" ? body.totalSpentUsd : null,
    canRun: body.hasRunCommand === true,
    useCommand: typeof body.useCommand === "string" ? body.useCommand : "",
    screens: screensLine(audit),
    behaviour: behaviourLine(rec(body.behaviour)),
    screenshotFolder: folderOfShots(audit),
  };
}

function screensLine(audit: Record<string, unknown>): string {
  const layer = rec(audit.layerB);
  if (layer.skipped === true) return layer.reason === "non-UI project" ? "No screens were opened: this kind of project has none." : `Screens were not checked: ${String(layer.reason ?? "unknown reason")}.`;
  const shots = Array.isArray(audit.screenshots) ? audit.screenshots.map(rec) : [];
  if (shots.length === 0) return "";
  const bad = shots.filter((shot) => shot.ok !== true).length;
  const pages = typeof audit.routesChecked === "number" ? audit.routesChecked : shots.length;
  return `Opened ${count(pages, "page")} in a real browser at desktop and phone width: ${bad === 0 ? "no problems seen" : `${count(bad, "screenshot")} ${bad === 1 ? "shows" : "show"} problems`}.`;
}

function behaviourLine(report: Record<string, unknown>): string {
  const rows = (value: unknown) => (Array.isArray(value) ? value.map(rec) : []);
  const tested = rows(report.tested);
  const failed = rows(report.failed);
  const skipped = rows(report.notTested);
  if (tested.length + failed.length + skipped.length === 0) return "";
  const named = (list: readonly Record<string, unknown>[], why: "detail" | "reason") =>
    list.slice(0, 3).map((row) => `${String(row.title)} (${String(row[why]).slice(0, 160)})`).join("; ");
  return [
    `Features used like a person would: ${String(tested.length)} tested and working, ${String(failed.length)} failed, ${String(skipped.length)} not tested.`,
    ...(failed.length > 0 ? [`Failed: ${named(failed, "detail")}.`] : []),
    // Every one is named; the reason is given for the first few.
    ...(skipped.length > 0 ? [`Not tested: ${named(skipped, "reason")}${skipped.length > 3 ? `; also ${skipped.slice(3, 15).map((row) => String(row.title)).join(", ")}` : ""}.`] : []),
    ...(Number(report.contractOnlyTasks) > 0 ? [`${count(Number(report.contractOnlyTasks), "task")} got only a check that the code is declared, not that it works.`] : []),
  ].join(" ");
}

function folderOfShots(audit: Record<string, unknown>): string {
  const first = Array.isArray(audit.screenshots) ? rec(audit.screenshots[0]).path : undefined;
  return typeof first === "string" ? path.dirname(first) : "";
}

const hasIssues = (summary: BuildSummary): boolean => summary.status !== "completed" || summary.failed.length > 0 || summary.notIncluded.length > 0;

const headline = (summary: BuildSummary): string =>
  hasIssues(summary) ? "Build finished with issues" : summary.notTried ? "Code written, app not tried" : "Your app is ready";

export function readyText(summary: BuildSummary, folder: string): string {
  const lines = [
    ...(summary.notTried ? [summary.noFeatureTried ? "No feature of the app was used, so nobody knows yet that it works." : "The app was not installed or tried, so nobody knows yet that it works."] : []),
    `${count(summary.accepted, "task")} accepted, ${String(summary.failed.length)} failed.`,
    ...(summary.failed.length > 0 ? [`Failed: ${summary.failed.slice(0, 5).join("; ")}.`] : []),
    ...(summary.notIncluded.length > 0 ? [`Left out of the build: ${summary.notIncluded.slice(0, 5).join(", ")}.`] : []),
    summary.audit,
    ...(summary.screens === "" ? [] : [summary.screens]),
    ...(summary.behaviour ? [summary.behaviour] : []),
    ...(summary.spentUsd !== null ? [`Spent so far: $${summary.spentUsd.toFixed(2)}.`] : []),
    `The new code is not in your folder "${folder}" yet.`,
    ...(summary.useCommand ? [`Once it is there, run "${summary.useCommand}" in that folder to use the app yourself; it prints the address. Run in Preview shows it on this computer only.`] : []),
    // A long path, so it goes last where it does not break up the sentences.
    ...(summary.screenshotFolder === "" ? [] : [`Screenshots: ${summary.screenshotFolder}`]),
  ];
  return lines.join(" ");
}

export function readyOptions(canRun: boolean): FormOptionSpec[] {
  return [
    ...(canRun ? [{ value: LAND_AND_RUN, label: "Put it in my folder and run it", description: "Adds the code to your branch, then opens it in Preview" }] : []),
    { value: LAND_ONLY, label: "Put it in my folder", description: "Adds the code to your branch. Your uncommitted edits are kept" },
    ...(canRun ? [{ value: RUN_ONLY, label: "Just run it in Preview", description: "Tries it from a separate copy. Your folder is not changed" }] : []),
    { value: KEEP_BRANCH, label: "Not now", description: "Keep it on the harness/integration branch" },
  ];
}

const OVERLAP_CHOICES: readonly FormOptionSpec[] = [
  { value: "land_separate_branch", label: "Put it on a new branch", description: "Your edits and your current branch stay exactly as they are" },
  { value: "commit_first_then_land", label: "I will commit my edits first", description: "Then say /land again" },
  { value: "side_by_side_diff", label: "Show me how to compare", description: "The command that shows both versions of those files" },
  { value: "cancel", label: "Cancel", description: "Change nothing" },
];

export class ReadyLandFlow {
  private readonly offered = new Set<number>();
  private readonly failures = new Map<string, string>();
  private readonly listener = (event: HarnessdEvent): void => this.onEvent(event);

  constructor(private readonly host: ReadyLandHost) {}

  start(): void {
    this.host.client.on("event", this.listener);
  }

  stop(): void {
    this.host.client.off("event", this.listener);
  }

  onEvent(event: HarnessdEvent): void {
    if (!this.host.accepts(event)) return;
    const payload = rec(event.payload);
    if (event.type === "build.task_failed" && typeof payload.taskId === "string") {
      const reason = typeof payload.reason === "string" ? payload.reason : payload.stage;
      this.failures.set(payload.taskId, typeof reason === "string" ? reason : "");
      return;
    }
    if (event.type === "build.task_accepted" && typeof payload.taskId === "string") {
      this.failures.delete(payload.taskId);
      return;
    }
    if (event.type !== "build.completed" || payload.readyToLand !== true) return;
    if (this.host.client.catchingUp || this.offered.has(event.seq)) return;
    const session = this.host.sessions().at(-1);
    if (session === undefined) return;
    this.offered.add(event.seq);
    void this.summarise(payload)
      .then((summary) => this.offer(session, summary))
      .catch((error: unknown) => this.host.log("ready.offer_failed", { error: String(error) }));
  }

  /** Titles are read only when something has to be named. */
  private async summarise(payload: Record<string, unknown>): Promise<BuildSummary> {
    const names = strings(payload.failedTaskIds).length + Object.keys(rec(payload.unlandedFeatures)).length > 0;
    return readBuildSummary(payload, this.failures, names ? await planTitles(this.host.client) : new Map());
  }

  /** The same words as the card, for the chat, where they are still there after the app is closed and opened again. */
  async report(payload: unknown, failures: Record<string, string> = {}): Promise<string | undefined> {
    if (rec(payload).readyToLand !== true) return undefined;
    // After a restart nothing was heard live: the kept end brings why each task failed.
    for (const [taskId, reason] of Object.entries(failures)) if (!this.failures.has(taskId)) this.failures.set(taskId, reason);
    const summary = await this.summarise(rec(payload));
    const again = summary.failed.length > 0 || summary.notIncluded.length > 0 ? " Say /build to try the unfinished work again." : "";
    return `${headline(summary)}. ${readyText(summary, path.basename(this.host.directory))}${again}`;
  }

  /** The ready card. Returns the form id (tests answer it). */
  async offer(sessionID: string, summary: BuildSummary): Promise<string | undefined> {
    const title = headline(summary);
    return this.host.forms.open(
      {
        sessionID,
        title,
        metadata: { kind: "ready" },
        fields: [
          {
            key: "decision",
            type: "string",
            title,
            // The chat screen shows the description, not the title, so the headline leads it.
            description: `${title}. ${readyText(summary, path.basename(this.host.directory))}`,
            required: true,
            custom: false,
            options: readyOptions(summary.canRun),
          },
        ],
      },
      (reply) => this.onReadyReply(sessionID, reply),
    );
  }

  /** `/land`, `/land undo`. Returns the words the command posts. */
  async landCommand(sessionID: string, args: string): Promise<string> {
    if (args.trim().toLowerCase() === "undo") {
      const result = rec(await this.host.client.call("landing.undo", {}, { timeoutMs: 120_000 }));
      return result.ok === true ? `Undone: ${String(result.targetBranch)} is as it was before the build was put in it.` : String(result.reason ?? "Nothing was undone.");
    }
    return this.land(sessionID, false);
  }

  /** `/run`: the latest build in Preview. The answer comes when the app is up, so the command returns at once. */
  runCommand(sessionID: string): string {
    this.runInBackground(sessionID);
    return STARTING;
  }

  private async onReadyReply(sessionID: string, reply: FormReply): Promise<void> {
    if (reply.decision === LAND_ONLY) return this.host.say(sessionID, await this.land(sessionID, false));
    if (reply.decision === LAND_AND_RUN) return this.host.say(sessionID, await this.land(sessionID, true));
    if (reply.decision === RUN_ONLY) {
      await this.host.say(sessionID, STARTING);
      this.runInBackground(sessionID);
      return;
    }
    await this.host.say(sessionID, KEPT);
  }

  /** Puts the build in the folder, or opens the overlap card. Returns what to say now. */
  private async land(sessionID: string, thenRun: boolean): Promise<string> {
    const report = rec(await this.host.client.call("landing.preflight", {}, { timeoutMs: 120_000 }));
    if (report.unlandedCommits === 0 && report.built === false) return NOTHING_BUILT;
    if (report.unlandedCommits === 0) {
      if (thenRun) this.runInBackground(sessionID);
      return thenRun ? `${NOTHING_TO_LAND} ${STARTING}` : NOTHING_TO_LAND;
    }
    if (report.path === "C" && report.detachedHead !== true) {
      await this.offerOverlap(sessionID, strings(report.overlappingPaths), thenRun);
      return "Some of your files were also changed by the build, so nothing has been touched yet. Choose what to do below.";
    }
    return this.execute(sessionID, {}, thenRun);
  }

  private async offerOverlap(sessionID: string, files: readonly string[], thenRun: boolean): Promise<void> {
    const shown = files.slice(0, 8).join(", ") + (files.length > 8 ? `, and ${String(files.length - 8)} more` : "");
    const title = "Your edits and the build touch the same files";
    await this.host.forms.open(
      {
        sessionID,
        title,
        metadata: { kind: "ready.overlap" },
        fields: [{ key: "decision", type: "string", title, description: `These files: ${shown}. Nothing has changed yet.`, required: true, custom: false, options: OVERLAP_CHOICES }],
      },
      async (reply) => {
        if (reply.decision === "land_separate_branch") {
          await this.host.say(sessionID, await this.execute(sessionID, { overlapChoice: reply.decision }, thenRun));
        } else if (reply.decision === "commit_first_then_land") {
          await this.host.say(sessionID, "Nothing was changed. Commit your edits to those files, then say /land again.");
        } else if (reply.decision === "side_by_side_diff") {
          const names = files.slice(0, 8).map((file) => `"${file}"`).join(" ");
          await this.host.say(sessionID, `Nothing was changed. This shows your version against the build's:\n\n\`git diff -R harness/integration -- ${names}\`\n\nThen say /land again.`);
        } else {
          await this.host.say(sessionID, KEPT);
        }
      },
    );
  }

  private async execute(sessionID: string, params: Record<string, unknown>, thenRun: boolean): Promise<string> {
    const result = rec(await this.host.client.call("landing.execute", params, { timeoutMs: 5 * 60_000 }));
    if (result.ok !== true) return String(result.reason ?? "The build could not be put in your folder. Nothing was changed.");
    const done =
      typeof result.newBranch === "string"
        ? `The build is on a new branch, ${result.newBranch}. Your files and current branch are unchanged: \`git switch ${result.newBranch}\` when you are ready.`
        : result.alreadyLanded === true
          ? NOTHING_TO_LAND
          : `Done: the build is now in your folder, on ${String(result.targetBranch ?? "your branch")}. Say /land undo to take it back out.`;
    if (!thenRun) return done;
    this.runInBackground(sessionID);
    return `${done}\n\n${STARTING}`;
  }

  /** Starting can take minutes, and card answers are handled one at a time: it does not hold them up. */
  private runInBackground(sessionID: string): void {
    void this.run(sessionID).catch(async (error: unknown) => {
      this.host.log("ready.run_failed", { error: String(error) });
      await this.host.say(sessionID, `Preview could not start: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
    });
  }

  private async run(sessionID: string): Promise<void> {
    const snapshot = rec(await this.host.client.call("preview.start", {}, { timeoutMs: RUN_TIMEOUT_MS }));
    if (snapshot.state === "running") {
      await this.host.openPanel("preview", sessionID);
      await this.host.say(sessionID, `Your app is running at ${String(snapshot.url)}. Open that address, or use the Preview panel.`);
      return;
    }
    if (snapshot.state === "idle") {
      await this.host.say(sessionID, "This project has no run command yet (no dev or start script), so there is nothing to show in Preview.");
      return;
    }
    await this.host.say(sessionID, `Preview could not start. ${String(snapshot.reason ?? snapshot.banner ?? "")}`.trim());
  }
}

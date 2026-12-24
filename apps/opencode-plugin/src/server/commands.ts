import { PROJECT_STAGE_IDS, type PanelId, type ProjectStageId } from "../rpc.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { isPlanOnlyProject } from "./discovery-notes.js";
import { PLAN_ONLY_TEXT, phaseLabel } from "../gui/view-model.js";
import { describePlan, readPlanSummary, retryPlanning, startBuild } from "./plan-flow.js";
import type { DiscoveryFlow } from "./discovery-controls.js";
import { stageSummary } from "./discovery-controls.js";
import type { UndoFlow } from "./undo-flow.js";
import type { FixMyselfFlow } from "./fix-myself-flow.js";
import type { ReadyLandFlow } from "./ready-land-flow.js";
import type { ShipFlow } from "./ship-flow.js";
import type { XrayFlow } from "./xray-flow.js";
import type { EfTurns, TurnOutcome } from "./turn.js";
import { plainFailure } from "./reason-text.js";

export interface CommandInvocation {
  readonly sessionID: string;
  readonly prompt?: unknown;
}
export interface CommandEditor {
  add(definition: { name: string; description?: string; execute: (input: CommandInvocation) => Promise<void> }): void;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Arguments after the command name, whatever shape the prompt object has. */
export function argsOf(prompt: unknown): string {
  if (typeof prompt === "string") return prompt.trim();
  const text = rec(prompt).text;
  return typeof text === "string" ? text.trim() : "";
}

export interface CommandHost {
  readonly client: HarnessdClient;
  readonly turns: EfTurns;
  readonly log: PluginLog;
  /** Accept-all, Autopilot and the stage, over harnessd's discovery controls. */
  readonly discovery: DiscoveryFlow;
  /** `/xray`: the brownfield X-Ray of this folder. */
  readonly xray: XrayFlow;
  /** `/undo`: the merged-feature undo, in native forms. */
  readonly undo: UndoFlow;
  /** `/fix-myself`: verifies a task the person fixed by hand, in a native form. */
  readonly fixMyself: FixMyselfFlow;
  /** `/ship`: pushes this branch and opens a pull request (and optionally deploys), after an approval card. */
  readonly ship: ShipFlow;
  /** `/land` and `/run`: the finished build, into the folder and into Preview. */
  readonly ready: ReadyLandFlow;
  /** This folder, for the X-Ray read. */
  readonly directory: string;
  ensureProject(sessionID: string): Promise<unknown>;
  /** Make the EF agent say `outcome` in `sessionID` without a model call. */
  speak(sessionID: string, outcome: TurnOutcome): Promise<void>;
  /** Switches a Quick Solo session into the EF Company agent when promoted. */
  switchToEfAgent?(sessionID: string): Promise<void>;
  /** Asks the desktop window to show an EF panel (the GUI part listens); absent in a plain TUI setup. */
  /** `sessionID` is the session that asked, when a command has one: the window showing that session acts on it. */
  openPanel?(panel: PanelId, sessionID?: string): Promise<void>;
  /** Whether this folder already has an EF project known to this plugin instance (it may have been opened earlier). */
  hasProject?(): boolean;
}

/** `/reef` with no EF project known for this folder: said in chat, since the Reef has nothing to show yet. */
export const REEF_NO_PROJECT_TEXT =
  "No EF project is open for this folder yet, so the Reef has no build to show. Start a discovery in an EF session, then say /reef again.";
export const REEF_DESKTOP_ONLY_TEXT = "The Reef panel opens in the EF Harness desktop app.";

const STAGE_USAGE = `Say /stage ${PROJECT_STAGE_IDS.join(", ")} to set the project stage.`;

/** Reads a stage word from a command argument; null for anything that is not one of the three stages. */
export function parseStageArg(args: string): ProjectStageId | null {
  const word = args.trim().toLowerCase();
  return (PROJECT_STAGE_IDS as readonly string[]).includes(word) ? (word as ProjectStageId) : null;
}

const opId = (name: string): string => `cmd-${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export async function statusText(client: HarnessdClient): Promise<string> {
  const snapshot = rec(await client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
  const sections = rec(snapshot.sections);
  const project = rec(sections.project);
  const discovery = rec(sections.discovery);
  const can = rec(rec(discovery.readiness).canStart);
  const preview = readPlanSummary({ planPreview: sections.planPreview, plan: sections.plan });
  const planOnly = discovery.planOnly === true;
  const phase = planOnly && project.phase === "plan_preview" ? PLAN_ONLY_TEXT : (phaseLabel(typeof project.phase === "string" ? project.phase : null) ?? "not started");
  const lines = [
    project.title ? `Project: ${String(project.title)} (${phase})` : "No EF project is open for this folder yet.",
    typeof can.headline === "string" ? `Discovery: ${can.headline}` : undefined,
    preview.available ? describePlan(preview, planOnly) : undefined,
    // How far the build is: tasks done, being worked on and waiting.
    typeof rec(sections.steering).statusLine === "string" ? String(rec(sections.steering).statusLine) : undefined,
  ].filter((line): line is string => line !== undefined);
  return lines.join("\n");
}

export function registerCommands(editor: CommandEditor, host: CommandHost): void {
  const define = (
    name: string,
    description: string,
    run: (sessionID: string, args: string) => Promise<TurnOutcome | string>,
  ): void => {
    editor.add({
      name,
      description,
      execute: async ({ sessionID, prompt }) => {
        let outcome: TurnOutcome;
        try {
          await host.ensureProject(sessionID);
          const result = await run(sessionID, argsOf(prompt));
          outcome = typeof result === "string" ? { text: result } : result;
        } catch (error) {
          host.log("command.failed", { name, error: String(error) });
          outcome = { text: `/${name} did not work: ${plainFailure(error)}` };
        }
        await host.speak(sessionID, outcome);
      },
    });
  };
  const { client, turns } = host;

  define("accept", "Accept every recommended answer for the open questions", async (session) => {
    const result = await host.discovery.acceptRecommended(session);
    return turns.fromResult(result.raw, result.text);
  });
  define("autopilot", "Let EF Harness answer routine questions: /autopilot on or off", async (session, args) => {
    const enabled = !/^(off|false|0|no)$/i.test(args);
    const result = await host.discovery.setAutopilot(enabled, session);
    const text = enabled
      ? "Autopilot is on. It answers routine questions and stops at must-ask ones."
      : "Autopilot is off. It stops before its next decision.";
    return turns.fromResult(result.raw, text);
  });
  define("stage", `Set the project stage: ${PROJECT_STAGE_IDS.join(", ")}`, async (session, args) => {
    const stage = parseStageArg(args);
    if (stage === null) return args.trim().length === 0 ? STAGE_USAGE : `Unknown stage "${args.trim()}". ${STAGE_USAGE}`;
    const raw = rec(await host.discovery.setStage(stage, session));
    return stageSummary({
      changed: raw.changed === true,
      label: typeof raw.label === "string" ? raw.label : stage,
      banner: typeof raw.banner === "string" ? raw.banner : null,
      reopened: Array.isArray(raw.reopened) ? raw.reopened.map(String) : [],
    });
  });
  define("xray", "Show what the repo does today (brownfield X-Ray)", (sessionID) => host.xray.show(sessionID, host.directory));
  define("combination", "Open the Combination panel", async () => {
    if (!host.openPanel) return "The Combination panel opens in the EF Harness desktop app.";
    await host.openPanel("combination");
    return "Opened Combination in the side panel.";
  });
  define("undo", "Undo a merged feature, after you confirm what it removes", (sessionID) => host.undo.start(sessionID));
  define("fix-myself", "Verify a task you fixed by hand, then commit it if it passes: /fix-myself T-4", (sessionID, args) =>
    host.fixMyself.start(sessionID, args),
  );
  define("ship", "Push this branch and open a pull request, after you approve the steps: /ship", (sessionID, args) =>
    host.ship.start(sessionID, args),
  );
  define("land", "Put the finished build into your folder: /land, or /land undo", (sessionID, args) => host.ready.landCommand(sessionID, args));
  define("run", "Run the latest build in the Preview panel: /run", async (sessionID) => host.ready.runCommand(sessionID));
  define("defer", "Decide the current question later", async (session) => {
    const snapshot = rec(await client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
    const card = rec(rec(rec(snapshot.sections).discovery).currentCard);
    const first = rec(Array.isArray(card.questions) ? card.questions[0] : undefined);
    if (typeof first.questionId !== "string") return "There is no open question to defer.";
    return turns.fromResult(
      await client.call("discovery.skipOrDefer", { questionId: first.questionId, reason: "Decide later", threadId: session }),
      "Deferred.",
    );
  });
  define("plan", "Show the plan summary", async () => {
    const summary = readPlanSummary(await client.call("plan.get", {}, { timeoutMs: 120_000 }));
    return `${describePlan(summary, await isPlanOnlyProject(client))}${summary.details}`;
  });
  define("retry", "Run planning again from where it stopped", async () => (await retryPlanning(client)).message);
  define("build", "Start the build: /build agents=3 L1=low L3=max (also: install, allow-internet)", async (_session, args) => (await startBuild(client, args)).message);
  define("answer", "See what EF asked you, and answer: /answer 2 use Postgres", async (_session, args) => {
    const listed = rec(await client.call("inbox.list", {}, { timeoutMs: 30_000 }));
    const items = (Array.isArray(listed.items) ? listed.items : []).map(rec);
    const found = /^#?(\d+)\s+([\s\S]+)$/.exec(args.trim());
    const item = found ? items.find((entry) => entry.number === Number(found[1])) : undefined;
    if (!found || !item) {
      if (items.length === 0) return "No open questions.";
      return `Open questions (answer with /answer <number> <your answer>):\n${items.map((entry) => `#${String(entry.number)} ${String(entry.question)}`).join("\n")}`;
    }
    await client.call("inbox.resolve", { id: String(item.id), resolution: "answered", answer: found[2]! }, { opId: opId("answer") });
    return `Saved your answer to #${found[1]!}. Agents on that feature will be told; run /build if the build has stopped.`;
  });
  define("pause", "Pause the build at the next safe point", async () => {
    const result = rec(await client.call("build.pauseAll", {}, { opId: opId("pause") }));
    return result.wasRunning === false ? "No build is running, so there is nothing to pause." : "Build paused.";
  });
  define("stop", "Stop the build", async () => {
    const result = rec(await client.call("build.stop", {}, { opId: opId("stop") }));
    return result.wasRunning === false ? "No build is running, so there is nothing to stop." : "Build stopped.";
  });
  define("resume", "Resume a paused build", async () => {
    const result = rec(await client.call("build.resume", { action: "Resume" }, { timeoutMs: 120_000 }));
    if (result.resumedBuildStatus === "running") return "The build is running.";
    return typeof result.resumedBuildStatus === "string" ? `Build ${result.resumedBuildStatus}.` : "There is no paused build to resume.";
  });
  define("status", "Show where the project stands", () => statusText(client));
  define("promote", "Promote a Quick Solo session into an EF Harness project thread", async (sessionID, args) => {
    await host.switchToEfAgent?.(sessionID);
    const trimmed = args.trim();
    if (trimmed.length === 0) {
      return "Promoted this session to EF Harness. Describe what you want to build or change next.";
    }
    return turns.userText(sessionID, trimmed, opId("promote"));
  });
  // `/reef` (P2.4): the Reef panel of this folder's build, the stage and Swarm panel with the view switcher. The window
  // focuses it when it is already open. With the daemon down the panel still opens: it shows the reconnecting Head.
  editor.add({
    name: "reef",
    description: "Open the Reef: the build's live stage and the Swarm panel",
    execute: async ({ sessionID }) => {
      let ensureError: unknown = null;
      try {
        await host.ensureProject(sessionID);
      } catch (error) {
        ensureError = error;
      }
      const known = host.hasProject ? host.hasProject() : ensureError === null;
      let text: string;
      if (!known) {
        text = REEF_NO_PROJECT_TEXT;
      } else if (!host.openPanel) {
        text = REEF_DESKTOP_ONLY_TEXT;
      } else {
        try {
          await host.openPanel("swarm", sessionID);
          text =
            ensureError === null
              ? "Opened the Reef in the side panel."
              : "Opened the Reef in the side panel. The EF daemon is not reachable, so it shows as reconnecting until it is.";
        } catch (error) {
          host.log("command.failed", { name: "reef", error: String(error) });
          text = `/reef did not work: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (ensureError !== null && known) host.log("command.reef_daemon_down", { error: String(ensureError) });
      await host.speak(sessionID, { text });
    },
  });
  // Plan D3: /office, /board and /canvas open the embedded panels in the desktop app (Phase 2).
  const panels = [
    ["office", "Office"],
    ["board", "Board"],
    ["canvas", "Canvas"],
    ["projects", "All projects"],
  ] as const;
  for (const [panel, title] of panels) {
    define(panel, `Open the ${title} panel`, async () => {
      if (!host.openPanel) return `The ${title} panel opens in the EF Harness desktop app.`;
      await host.openPanel(panel);
      return `Opened ${title} in the side panel.`;
    });
  }
}

import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { describePlan, readPlanSummary, startBuild } from "./plan-flow.js";
import type { EfTurns, TurnOutcome } from "./turn.js";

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
  ensureProject(sessionID: string): Promise<unknown>;
  /** Make the EF agent say `outcome` in `sessionID` without a model call. */
  speak(sessionID: string, outcome: TurnOutcome): Promise<void>;
  /** Switches a Quick Solo session into the EF Company agent when promoted. */
  switchToEfAgent?(sessionID: string): Promise<void>;
  /** Asks the desktop window to show an EF panel (the GUI part listens); absent in a plain TUI setup. */
  openPanel?(panel: "office" | "board" | "canvas" | "projects"): Promise<void>;
}

const opId = (name: string): string => `cmd-${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export async function statusText(client: HarnessdClient): Promise<string> {
  const snapshot = rec(await client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
  const sections = rec(snapshot.sections);
  const project = rec(sections.project);
  const discovery = rec(sections.discovery);
  const can = rec(rec(discovery.readiness).canStart);
  const preview = readPlanSummary({ planPreview: sections.planPreview, plan: sections.plan });
  const lines = [
    project.title ? `Project: ${String(project.title)} (${String(project.phase ?? "unknown phase")})` : "No EF project is open for this folder yet.",
    typeof can.headline === "string" ? `Discovery: ${can.headline}` : undefined,
    preview.available ? describePlan(preview) : undefined,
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
          outcome = { text: `/${name} did not work: ${error instanceof Error ? error.message : String(error)}` };
        }
        await host.speak(sessionID, outcome);
      },
    });
  };
  const { client, turns } = host;

  define("accept", "Accept every recommended answer for the open questions", async () =>
    turns.fromResult(await client.call("discovery.acceptRecommended", { scope: "open", includeMustAsk: false }), "Accepted the recommended answers."),
  );
  define("autopilot", "Let EF Harness answer routine questions: /autopilot on or off", async (_session, args) => {
    const enabled = !/^(off|false|0|no)$/i.test(args);
    const result = await client.call("discovery.autopilot", { enabled });
    return turns.fromResult(result, `Autopilot is ${enabled ? "on" : "off"}.`);
  });
  define("defer", "Decide the current question later", async () => {
    const snapshot = rec(await client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
    const card = rec(rec(rec(snapshot.sections).discovery).currentCard);
    const first = rec(Array.isArray(card.questions) ? card.questions[0] : undefined);
    if (typeof first.questionId !== "string") return "There is no open question to defer.";
    return turns.fromResult(await client.call("discovery.skipOrDefer", { questionId: first.questionId, reason: "Decide later" }), "Deferred.");
  });
  define("plan", "Show the plan summary", async () => describePlan(readPlanSummary(await client.call("plan.get", {}, { timeoutMs: 120_000 }))));
  define("build", "Approve the plan and start the build", async () => (await startBuild(client)).message);
  define("pause", "Pause the build at the next safe point", async () => {
    await client.call("build.pauseAll", {}, { opId: opId("pause") });
    return "Build paused.";
  });
  define("stop", "Stop the build", async () => {
    await client.call("build.stop", {}, { opId: opId("stop") });
    return "Build stopped.";
  });
  define("resume", "Resume a paused build", async () => {
    const result = rec(await client.call("build.resume", { action: "Resume" }, { timeoutMs: 120_000 }));
    return typeof result.resumedBuildStatus === "string" ? `Build ${result.resumedBuildStatus}.` : "Resume requested.";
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

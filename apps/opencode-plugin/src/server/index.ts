import path from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { AGENT_ID, PROVIDER_ID, registerBrainProvider, registerEfAgent } from "./agent.js";
import { BRAIN_PACKAGE, HarnessdBrainModel } from "./brain-model.js";
import { EfChatActions } from "./chat-actions.js";
import { CoexistenceGuard } from "./coexistence.js";
import { registerCommands, statusText } from "./commands.js";
import { resolveConfig } from "./config.js";
import { PlanForms } from "./forms.js";
import { HarnessdClient, type HarnessdEvent } from "./harnessd/client.js";
import { ensureHarnessd } from "./harnessd/launch.js";
import { createLog } from "./log.js";
import { ProgressFeed } from "./progress.js";
import { ProjectMap } from "./project-map.js";
import { EfTurns, type Storage } from "./turn.js";
import { EfRpc } from "../rpc.js";
import { NeedsYouWatcher } from "./needs-you.js";
import { HostModelGateway, registerGatewayAgent } from "./models.js";
import { changesStatus, createRpcHandlers } from "./rpc-handlers.js";

const here = (() => {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
})();

/**
 * The EF Harness server plugin for OpenCode v2. `setup` wires one harnessd connection into: the EF Company
 * agent and EF Brain virtual model (D2), the question bridge (D3), progress as synthetic items (D4), the plan
 * form, slash commands and project mapping (D9). Nothing here talks to a language model.
 */
export default Plugin.define({
  id: "ef-harness",
  setup: async (ctx) => {
    const config = resolveConfig(ctx.options as Record<string, unknown>, process.env, [ctx.location.directory, here, process.cwd()]);
    const log = createLog(config.logFile);
    const client = new HarnessdClient(config, log);
    const storage = ctx.storage as unknown as Storage;
    const projects = new ProjectMap(client, ctx.location.directory, log);
    const locationRec = ctx.location as unknown as { projectID?: string; project?: { id?: string } };
    const ocProjectId = locationRec.projectID ?? locationRec.project?.id;
    if (typeof ocProjectId === "string" && ocProjectId.length > 0) {
      projects.setOpenCodeProjectId(ocProjectId);
    }
    // Fusion M1: every project-scoped harnessd call from this folder names this folder's project.
    client.projectScope = () => projects.projectId;
    const turns = new EfTurns(client, projects, storage, log);
    const coexistence = new CoexistenceGuard(ctx.location.directory);
    const chatActions = new EfChatActions(client, projects, ctx.session as never, log);
    const ours = (event: HarnessdEvent): boolean =>
      event.projectId === null || event.projectId === undefined || event.projectId === projects.projectId;

    // Start harnessd lazily and retry a failed start on the next call instead of failing OpenCode's startup.
    let ready: Promise<void> | undefined;
    let started = false;
    let recovering: Promise<void> | undefined;
    client.gate = () => {
      if (started && !client.connected) {
        // harnessd went away (crash, restart, update). The pipe client keeps reconnecting by itself and re-reads
        // the token, so all that is missing is a daemon to connect to.
        recovering ??= (async () => {
          const { outcome } = await ensureHarnessd(config, log);
          log("setup.daemon_recovered", { outcome });
          await client.waitConnected(config.launchTimeoutMs);
        })().finally(() => {
          recovering = undefined;
        });
        return recovering;
      }
      ready ??= (async () => {
        const { outcome } = await ensureHarnessd(config, log);
        log("setup.daemon", { outcome });
        await client.connect();
        started = true;
      })().catch((error: unknown) => {
        ready = undefined;
        log("setup.daemon_failed", { error: String(error) });
        throw error;
      });
      return ready;
    };
    void client.gate().catch(() => undefined);

    const speak = async (sessionID: string, outcome: Parameters<typeof turns.scripted.set>[1]): Promise<void> => {
      turns.scripted.set(sessionID, outcome);
      try {
        await ctx.session.switchAgent({ sessionID, agent: AGENT_ID } as never);
      } catch (error) {
        log("speak.switch_agent_failed", { error: String(error) });
      }
      await ctx.session.synthetic({ sessionID, text: "[EF] reply", description: "EF Harness reply", metadata: { ef: true }, resume: true } as never);
    };
    const say = (sessionID: string, text: string): Promise<void> => speak(sessionID, { text });

    // RPC events to the GUI and TUI parts; a no-op until the contract is registered below.
    const emitter: { emit?: (name: string, data: Record<string, unknown>) => Promise<void> } = {};
    const emitEvent = async (name: "status" | "milestone" | "needsYou" | "openPanel", data: Record<string, unknown>): Promise<void> => {
      try {
        await emitter.emit?.(name, data);
      } catch (error) {
        log("rpc.emit_failed", { name, error: String(error) });
      }
    };

    const forms = new PlanForms(client, { create: (input) => ctx.session.form.create(input as never) }, say, log);
    const feed = new ProgressFeed(
      client,
      () => projects.sessionIDs,
      (input) => ctx.session.synthetic(input as never),
      log,
      (milestone, event) => {
        const session = projects.sessionIDs.at(-1);
        if (!session) return;
        if (milestone.type === "pipeline.plan_preview") {
          void forms.offer(session).catch((error: unknown) => log("form.plan_offer_failed", { error: String(error) }));
        } else if (milestone.type === "pipeline.failed") {
          void forms.offerRetry(session, event.seq, milestone.text).catch((error: unknown) => log("form.retry_offer_failed", { error: String(error) }));
        }
        void emitEvent("milestone", { type: milestone.type, text: milestone.text, seq: event.seq, projectId: projects.projectId });
      },
      ours,
    );
    feed.start();

    await registerBrainProvider(ctx as never, BRAIN_PACKAGE);
    await registerEfAgent(ctx as never);
    await registerGatewayAgent(ctx as never);
    const hostModels = new HostModelGateway(ctx as never, log);
    await ctx.session.hook("context", (event) => {
      hostModels.applyContext(event as never);
    });
    client.registerHost({ kind: "opencode", capabilities: ["models"] }, (method, params) =>
      hostModels.handleRequest(method, params),
    );
    await ctx.aisdk.hook(
      "sdk",
      (event) => {
        if (event.package !== BRAIN_PACKAGE) return;
        event.sdk = { languageModel: (modelID: string) => new HarnessdBrainModel(modelID, client, turns, log) };
      },
      { providerID: PROVIDER_ID },
    );
    await ctx.session.hook(
      "title",
      (event) => {
        event.result = projects.project?.title ?? "EF Harness project";
      },
      { providerID: PROVIDER_ID },
    );
    await ctx.session.hook(
      "compaction",
      async (event) => {
        event.result = { summary: await statusText(client).catch(() => "EF Harness project; see /status.") };
      },
      { providerID: PROVIDER_ID },
    );
    await ctx.command.transform((editor) =>
      registerCommands(editor as never, {
        client,
        turns,
        log,
        ensureProject: (sessionID) => projects.ensureOpen(sessionID),
        speak,
        switchToEfAgent: async (sessionID) => {
          await ctx.session.switchAgent({ sessionID, agent: AGENT_ID } as never).catch(() => undefined);
        },
        openPanel: (panel) => emitEvent("openPanel", { panel, directory: ctx.location.directory }),
      }),
    );

    const toolApi = (ctx as unknown as {
      tool?: {
        hook?(
          event: "execute.before",
          handler: (input: { sessionID: string; tool: string; args?: Record<string, unknown> }) => Promise<void> | void,
        ): Promise<unknown>;
      };
    }).tool;
    await toolApi?.hook?.("execute.before", (input) => {
      coexistence.checkToolExecution({
        sessionID: input.sessionID,
        tool: input.tool,
        ...(input.args ? { args: input.args } : {}),
        isEfSession: projects.hasSession(input.sessionID),
      });
    });

    let disposed = false;
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe()) {
          if (disposed) break;
          await forms.onOpenCodeEvent(event).catch((error: unknown) => log("form.event_failed", { error: String(error) }));
          await chatActions.onHostEvent(event).catch((error: unknown) => log("chat_action.event_failed", { error: String(error) }));
        }
      } catch (error) {
        if (!disposed) log("event.watch_failed", { error: String(error) });
      }
    })();

    const handlers = createRpcHandlers({
      client,
      projects,
      log,
      directory: ctx.location.directory,
      ensureProject: () => projects.ensureKnown(),
      emitOpenPanel: (panel) => emitEvent("openPanel", { panel, directory: ctx.location.directory }),
    });
    const registration = await ctx.rpc.register(EfRpc, {
      status: async () => (await handlers.status()) as never,
      snapshot: async () => (await handlers.snapshot()) as never,
      projects: async () => (await handlers.projects()) as never,
      setForeground: async () => (await handlers.setForeground()) as never,
      openPanel: async (input) => (await handlers.openPanel(input)) as never,
      roleModels: async () => (await handlers.roleModels()) as never,
      setRoleModels: async (input) => (await handlers.setRoleModels(input)) as never,
      saveKey: async (input) => (await handlers.saveKey(input)) as never,
      approvePlan: async () => (await handlers.approvePlan()) as never,
      buildControl: async (input) => (await handlers.buildControl(input)) as never,
    });
    emitter.emit = registration.events.emit as unknown as (name: string, data: Record<string, unknown>) => Promise<void>;

    // The header slot follows this folder's status: pushed on connection changes and on events that move it.
    let statusTimer: ReturnType<typeof setTimeout> | undefined;
    const pushStatus = (): void => {
      if (statusTimer) return;
      statusTimer = setTimeout(() => {
        statusTimer = undefined;
        void handlers
          .status()
          .then((value) => emitEvent("status", value as unknown as Record<string, unknown>))
          .catch((error: unknown) => log("rpc.status_push_failed", { error: String(error) }));
      }, 500);
    };
    client.on("connected", pushStatus);
    client.on("disconnected", pushStatus);
    client.on("event", (event: HarnessdEvent) => {
      if (ours(event)) coexistence.onDaemonEvent(event);
      if (ours(event) && changesStatus(event)) pushStatus();
    });

    const needsYou = new NeedsYouWatcher(
      client,
      {
        projectId: () => projects.projectId,
        projectTitle: () => projects.project?.title ?? "EF project",
        sessions: () => projects.sessionIDs,
        busy: () => turns.busy,
        lastTurnEndedAt: () => turns.lastTurnEndedAt,
        postSynthetic: (input) => ctx.session.synthetic(input as never),
        emit: (notice) => emitEvent("needsYou", notice as unknown as Record<string, unknown>),
      },
      log,
    );
    needsYou.start();

    log("setup.done", { directory: ctx.location.directory, pipePath: config.pipePath });
    return async () => {
      disposed = true;
      feed.stop();
      needsYou.stop();
      if (statusTimer) clearTimeout(statusTimer);
      await client.close().catch(() => undefined);
      log("cleanup");
    };
  },
});

import { withBootStep } from "./boot-step.js";
import { createStatusReuse } from "./status-reuse.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { AGENT_ID, PROVIDER_ID, registerBrainProvider, registerEfAgent } from "./agent.js";
import { BRAIN_PACKAGE, HarnessdBrainModel, noteOwnLine } from "./brain-model.js";
import { EfChatActions } from "./chat-actions.js";
import { CoexistenceGuard } from "./coexistence.js";
import { registerCommands, statusText } from "./commands.js";
import { resolveConfig } from "./config.js";
import { PlanForms } from "./forms.js";
import { asQuestionForm } from "./question-form.js";
import { HarnessdClient, type HarnessdEvent } from "./harnessd/client.js";
import { withinMs } from "./harnessd/bounded.js";
import { ensureHarnessd, probeDaemon } from "./harnessd/launch.js";
import { DaemonSupervisor } from "./harnessd/supervisor.js";
import { createFileLog, createLog, defaultLogFile, type PluginLog } from "./log.js";
import { defaultProfileDir } from "./config.js";
import { lastChat, leaveChats, rememberChat, takeChats } from "./chat-handover.js";
import { ProjectMap } from "./project-map.js";
import { EfTurns, type Storage } from "./turn.js";
import { EfRpc } from "../rpc.js";
import { createPlanningRepairModel, progressSpendUsd } from "../gui/view-model.js";
import { NeedsYouWatcher } from "./needs-you.js";
import { PermissionCardWatcher } from "./permission-cards.js";
import { HostModelGateway, registerGatewayAgent } from "./models.js";
import { changesStatus, createRpcHandlers } from "./rpc-handlers.js";
import { ChatTargetStore } from "../chat-target.js";
import crypto from "node:crypto";
import { ActionForms } from "./action-forms.js";
import { DiscoveryFlow } from "./discovery-controls.js";
import { folderState, shouldOfferStarter } from "./starter.js";
import { offerStarterOnce } from "./offer-claim.js";
import { OpenHook } from "./open-hook.js";
import { planningRetryFromResume } from "./stopped-retry.js";
import { offerWelcomeBack, readWelcomeBack, shouldOfferWelcomeBack } from "./welcome-back.js";
import { XrayFlow } from "./xray-flow.js";
import { UndoFlow } from "./undo-flow.js";
import { ProjectPlaceFlow } from "./project-place-flow.js";
import { SteeringPreviewFlow } from "./steering-preview-flow.js";
import { FixMyselfFlow } from "./fix-myself-flow.js";
import { ShipFlow } from "./ship-flow.js";
import { ReadyLandFlow } from "./ready-land-flow.js";
import { wireLiveSurfaces } from "./live-wiring.js";

const here = (() => {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
})();

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Bounds on the waits setup no longer holds the header for (B6). */
const HOST_STEP_MS = 5_000;
const PROBE_MS = 3_000;

/**
 * One host registration, bounded and logged (B6). A host that never answers leaves this one feature off and says so in
 * the log; it never holds the RPC surface, the status header or the daemon launch.
 */
async function hostStep(log: PluginLog, name: string, work: () => unknown): Promise<void> {
  try {
    await withinMs(Promise.resolve().then(work), HOST_STEP_MS, `host step ${name} did not answer within ${HOST_STEP_MS} ms`);
  } catch (error) {
    log("setup.host_step_failed", { step: name, error: String(error) });
  }
}

/**
 * The EF Harness server plugin for OpenCode v2. `setup` wires one harnessd connection into: the EF Company
 * agent and EF Brain virtual model (D2), the question bridge (D3), progress as synthetic items (D4), the plan
 * form, slash commands and project mapping (D9). Nothing here talks to a language model.
 */
type PluginSetupContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0];

/**
 * Plugin init, once per folder. It is wrapped by `diagnosedSetup`, so a failure anywhere in here is written to the plugin
 * log before the host sees it (B7).
 */
async function setupPlugin(ctx: PluginSetupContext) {
    const config = resolveConfig(ctx.options as Record<string, unknown>, process.env, [ctx.location.directory, here, process.cwd()]);
    const log = config.logFile === undefined ? createFileLog(defaultLogFile(config.profileDir)) : createLog(config.logFile);
    // The first line of every init: written before any await, so a startup that never finishes still shows it started (B6).
    log("setup.start", { directory: ctx.location.directory, pipePath: config.pipePath, autoLaunch: config.autoLaunch });
    const client = new HarnessdClient(config, log);
    const storage = ctx.storage as unknown as Storage;
    const projects = new ProjectMap(client, ctx.location.directory, log);
    for (const chat of takeChats(ctx.location.directory)) projects.noteSession(chat.sessionID, chat.workItemId);
    const locationRec = ctx.location as unknown as { projectID?: string; project?: { id?: string } };
    const ocProjectId = locationRec.projectID ?? locationRec.project?.id;
    if (typeof ocProjectId === "string" && ocProjectId.length > 0) {
      projects.setOpenCodeProjectId(ocProjectId);
    }
    // Fusion M1: every project-scoped harnessd call from this folder names this folder's project.
    client.projectScope = () => projects.projectId;
    const turns = new EfTurns(client, projects, storage, log);
    // The Canvas or Preview target the next chat message is about (P1.3): one per folder, read by each user message.
    const chatTargets = new ChatTargetStore();
    turns.chatTarget = chatTargets;
    const coexistence = new CoexistenceGuard(ctx.location.directory);
    const chatActions = new EfChatActions(client, projects, ctx.session as never, log);
    const ours = (event: HarnessdEvent): boolean =>
      event.projectId === null || event.projectId === undefined || event.projectId === projects.projectId;

    // Start harnessd lazily through the supervisor (P0.3.3): one launch at a time, backoff between automatic retries,
    // a stop after the automatic attempts, and a manual Retry that re-reads the config. Nothing here fails OpenCode's startup.
    let attached = false;
    // Filled in once the status push exists below; a launch that reports before then has nothing to push yet.
    let onBackendChange: () => void = () => undefined;
    let bootProfileDir: string | undefined;
    const supervisor = new DaemonSupervisor({
      resolve: () => resolveConfig(ctx.options as Record<string, unknown>, process.env, [ctx.location.directory, here, process.cwd()]),
      isConnected: () => client.connected,
      // A matching daemon listening now, so a failed supervisor recovers on its own (see DaemonSupervisor.listeningNow).
      probe: async (current) => {
        // Bounded: a probe that never answers must not hold a recovering launch (B6).
        const answer = await withinMs(probeDaemon(current), PROBE_MS, `daemon probe did not answer within ${PROBE_MS} ms`).catch(() => null);
        return answer !== null && (current.daemonVersion === undefined || answer.daemonVersion === current.daemonVersion);
      },
      launch: async (current) => {
        bootProfileDir = current.profileDir;
        const { outcome } = await ensureHarnessd(current, log);
        log("setup.daemon", { outcome });
        if (!attached) {
          // Bounded: a connect that never completes must fail the attempt (banner, Retry), not leave the backend "starting".
          try {
            await withinMs(
              client.connect(),
              current.launchTimeoutMs,
              `harnessd did not become ready: the pipe connection to ${current.pipePath} was not accepted within ${current.launchTimeoutMs} ms`,
            );
          } catch (error) {
            // Reset any wedged initial pipe client so the next attempt starts with a fresh connection.
            client.resetPipe();
            throw error;
          }
          attached = true;
        } else {
          // harnessd went away (crash, restart, update). waitConnected waits briefly for automatic reconnect and
          // resets a wedged pipe client automatically if the daemon is already listening.
          await client.waitConnected(current.launchTimeoutMs);
        }
      },
      log,
      onChange: () => onBackendChange(),
    });
    client.gate = async () => {
      await supervisor.ensureReady();
      // Multi-tab guardrail: if this tab joined another tab's in-flight launch on the same pipe,
      // the daemon is now running — ensure THIS tab's pipe client is attached too.
      if (!client.connected) {
        await supervisor.ensureReady();
      }
    };
    // The first launch starts at init, not on the first chat turn (B6). A failure is a banner, not a startup error.
    void supervisor.ensureReady().catch(() => undefined);

    const speak = async (sessionID: string, outcome: Parameters<typeof turns.scripted.set>[1]): Promise<void> => {
      turns.scripted.set(sessionID, outcome);
      try {
        await ctx.session.switchAgent({ sessionID, agent: AGENT_ID } as never);
      } catch (error) {
        log("speak.switch_agent_failed", { error: String(error) });
      }
      try {
        await ctx.session.synthetic({ sessionID, text: "[EF] reply", description: "EF Harness reply", metadata: { ef: true }, resume: true } as never);
      } catch (error) {
        // The turn never started, so the scripted outcome must not wait for the person's next message.
        turns.scripted.delete(sessionID);
        throw error;
      }
    };
    const say = (sessionID: string, text: string): Promise<void> => speak(sessionID, { text });

    // RPC events to the GUI and TUI parts; a no-op until the contract is registered below.
    const emitter: { emit?: (name: string, data: Record<string, unknown>) => Promise<void> } = {};
    const emitEvent = async (name: "status" | "milestone" | "needsYou" | "permissionCards" | "openPanel" | "openSettings" | "planningRepair", data: Record<string, unknown>): Promise<void> => {
      try {
        await emitter.emit?.(name, data);
      } catch (error) {
        log("rpc.emit_failed", { name, error: String(error) });
      }
    };

    // Native forms the plugin opens for one decision each: welcome-back, the starter, the X-Ray retry, /undo. A failed
    // handler reports into the session in words the person can act on.
    const createForm = (input: Record<string, unknown>): Promise<unknown> => ctx.session.form.create(asQuestionForm(input) as never);
    const actionForms = new ActionForms(
      { create: createForm },
      log,
      (sessionID, message) => say(sessionID, message),
    );
    const discovery = new DiscoveryFlow({ client, log, recentThread: () => projects.recentSessionID });
    const xray = new XrayFlow({
      client,
      forms: actionForms,
      log,
      say,
      // A chat whose project was just placed came with its request.
      alreadyAsked: async (sessionID) => Boolean(await storage.get(`project-choice:${sessionID}`)),
      openPanel: (panel) => emitEvent("openPanel", { panel, directory: ctx.location.directory }),
    });
    const undo = new UndoFlow({ client, forms: actionForms, log, say });
    const fixMyself = new FixMyselfFlow({ client, forms: actionForms, say });
    const ship = new ShipFlow({ client, forms: actionForms, say });
    // Mid-build change card (MUST 4): a chat message that would hold a running task waits for Apply or Cancel. Apply sends
    // the same text through the real steering path, with the gate skipped so it is not asked again.
    const steeringPreview = new SteeringPreviewFlow({
      client,
      forms: actionForms,
      post: speak,
      apply: (sid, text) =>
        turns.userText(sid, text, `steer-apply-${crypto.randomUUID()}`, { skipSteeringGate: true, selectTarget: turns.takeHeldTarget(sid) }),
      log,
    });
    turns.steeringGate = (sid, text) => steeringPreview.gate(sid, text);

    // Forward-declared so ProjectPlaceFlow can attach the live Updates follower when "Continue this project" starts architecture/planning.
    let attachLiveUpdates: (sessionID: string) => void = () => undefined;

    // Before a chat's first message in a folder that is not empty: a new folder, or a place the person types.
    const projectPlace = new ProjectPlaceFlow({
      client,
      directory: ctx.location.directory,
      forms: actionForms,
      storage,
      projects,
      move: async (sessionID, directory) => {
        await ctx.session.move({ sessionID, directory } as never);
      },
      prompt: async (sessionID, text) => {
        await ctx.session.prompt({ sessionID, text } as never);
      },
      apply: (sid, text) => turns.userText(sid, text, `project-here-${crypto.randomUUID()}`, { skipProjectGate: true }),
      post: speak,
      onContinueStarted: async (sessionID) => {
        await projects.ensureOpen(sessionID).catch(() => undefined);
        attachLiveUpdates(sessionID);
      },
      cancel: async (sessionID, formID) => {
        await ctx.session.form.cancel({ sessionID, formID } as never);
      },
      log,
    });
    turns.waitForBackendReady = () => supervisor.waitUntilReady(Math.max(config.bootTimeoutMs ?? 90_000, 90_000));
    turns.projectGate = (sid, text) => projectPlace.gate(sid, text);
    turns.takeArrivalNote = (sid) => projectPlace.takeNote(sid);

    const forms = new PlanForms(
      client,
      { create: createForm },
      say,
      log,
      { openSettings: () => void emitEvent("openSettings", {}) },
    );
    // The milestone feed, the planning follow and the Canvas on architecture: one wiring (live-wiring.ts), shared with the tests.
    let lastSpendUsd: number | null = null;
    const live = wireLiveSurfaces({
      client,
      turns,
      sessions: () => projects.sessionIDs,
      projectId: () => projects.projectId,
      accepts: ours,
      post: (input) => ctx.session.synthetic(input as never),
      speak: (sessionID, outcome) => speak(sessionID, outcome),
      costUsd: () => lastSpendUsd,
      log,
      openPanel: (panel) => void emitEvent("openPanel", { panel, directory: ctx.location.directory }),
      emitMilestone: (milestone, event) =>
        void emitEvent("milestone", { type: milestone.type, text: milestone.text, seq: event.seq, projectId: projects.projectId }),
      offerPlanForm: (sessionID) => forms.offer(sessionID),
      offerRetryForm: (sessionID, seq, text) => forms.offerRetry(sessionID, seq, text),
      offerTryForm: (sessionID, seq) => forms.offerTry(sessionID, seq),
      buildReport: (payload, failures) => ready.report(payload, failures),
    });
    attachLiveUpdates = (sessionID) => live.attach(sessionID);

    // The app was closed and opened again: the run that goes on writes into the chat the person last wrote in. Only once
    // the project is known, or that chat would be told about the runs of other projects.
    client.once("connected", () => {
      void (async () => {
        if (projects.sessionIDs.length > 0) return;
        const chat = await lastChat(storage, ctx.location.directory);
        if (chat === null) return;
        await projects.lookup();
        if (projects.project === null || projects.sessionIDs.length > 0) return;
        projects.noteSession(chat.sessionID, chat.workItemId);
        live.attach(chat.sessionID);
      })().catch((error: unknown) => log("chat.last_failed", { error: String(error) }));
    });

    // The end of a build: the "Your app is ready" card, `/land` and `/run`.
    const ready = new ReadyLandFlow({
      client,
      forms: actionForms,
      log,
      say,
      directory: ctx.location.directory,
      sessions: () => projects.sessionIDs,
      accepts: ours,
      openPanel: (panel, sessionID) => emitEvent("openPanel", { panel, directory: ctx.location.directory, sessionID }),
    });
    ready.start();

    // Host registrations run in the background, one at a time, each bounded and logged (B6). None of them holds the RPC
    // surface, the status header or the daemon launch; a host that never answers one leaves that one feature off.
    const hostModels = new HostModelGateway(ctx as never, log);
    client.registerHost({ kind: "opencode", capabilities: ["models"] }, (method, params) =>
      hostModels.handleRequest(method, params),
    );
    void (async () => {
      await hostStep(log, "brain_provider", () => registerBrainProvider(ctx as never, BRAIN_PACKAGE));
      await hostStep(log, "ef_agent", () => registerEfAgent(ctx as never));
      await hostStep(log, "gateway_agent", () => registerGatewayAgent(ctx as never));
      // The app runs `generate` for session.generate and `context` for a normal turn; a gateway call needs the first.
      for (const kind of ["context", "generate"] as const) {
        await hostStep(log, `${kind}_hook`, () =>
          ctx.session.hook(kind, (event) => {
            if (kind === "context") noteOwnLine(turns.ownLast, event.sessionID, event.messages);
            hostModels.applyContext(event as never);
          }),
        );
      }
      await hostStep(log, "sdk_hook", () =>
        ctx.aisdk.hook(
          "sdk",
          (event) => {
            if (event.package !== BRAIN_PACKAGE) return;
            event.sdk = {
              languageModel: (modelID: string) => new HarnessdBrainModel(modelID, client, turns, log, ours, () => lastSpendUsd),
            };
          },
          { providerID: PROVIDER_ID },
        ),
      );
      await hostStep(log, "title_hook", () =>
        ctx.session.hook(
          "title",
          (event) => {
            event.result = projects.project?.title ?? "EF Harness project";
          },
          { providerID: PROVIDER_ID },
        ),
      );
      await hostStep(log, "compaction_hook", () =>
        ctx.session.hook(
          "compaction",
          async (event) => {
            event.result = { summary: await statusText(client).catch(() => "EF Harness project; see /status.") };
          },
          { providerID: PROVIDER_ID },
        ),
      );
      await hostStep(log, "commands", () =>
        ctx.command.transform((editor) =>
          registerCommands(editor as never, {
            client,
            turns,
            log,
            ensureProject: (sessionID) => projects.ensureOpen(sessionID),
            hasProject: () => projects.project !== null,
            speak,
            switchToEfAgent: async (sessionID) => {
              await ctx.session.switchAgent({ sessionID, agent: AGENT_ID } as never).catch(() => undefined);
            },
            // The session that asked (`/reef`) rides along, so only the window showing it opens the panel.
            openPanel: (panel, sessionID) =>
              emitEvent("openPanel", {
                panel,
                directory: ctx.location.directory,
                ...(sessionID === undefined ? {} : { sessionID }),
              }),
            discovery,
            xray,
            undo,
            fixMyself,
            ship,
            ready,
            directory: ctx.location.directory,
          }),
        ),
      );
      await hostStep(log, "tool_guard", () => {
        const toolApi = (ctx as unknown as {
          tool?: {
            hook?(
              event: "execute.before",
              handler: (input: { sessionID: string; tool: string; args?: Record<string, unknown> }) => Promise<void> | void,
            ): Promise<unknown>;
          };
        }).tool;
        return toolApi?.hook?.("execute.before", (input) => {
          coexistence.checkToolExecution({
            sessionID: input.sessionID,
            tool: input.tool,
            ...(input.args ? { args: input.args } : {}),
            isEfSession: projects.hasSession(input.sessionID),
          });
        });
      });
    })();

    let disposed = false;
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe()) {
          if (disposed) break;
          await forms.onOpenCodeEvent(event).catch((error: unknown) => log("form.event_failed", { error: String(error) }));
          await actionForms.onOpenCodeEvent(event).catch((error: unknown) => log("action_form.event_failed", { error: String(error) }));
          await chatActions.onHostEvent(event).catch((error: unknown) => log("chat_action.event_failed", { error: String(error) }));
        }
      } catch (error) {
        if (!disposed) log("event.watch_failed", { error: String(error) });
      }
    })();

    // The opening hook, once per plugin instance, when a window shows one of this folder's sessions. In order: the
    // welcome-back of a project with prior state (its form runs nothing until Resume), else the five-question starter on
    // an empty writable folder with no discovery yet. An existing repo with code gets its X-Ray either way.
    // Armed until the daemon is connected: a session event during a daemon start does nothing and the next one runs it.
    // Two windows on one project both run this; the daemon's offer claims let only one of them offer each step (MUST 6).
    const openHook = new OpenHook(
      () => client.connected,
      async (sessionID) => {
        try {
          const folder = folderState(ctx.location.directory);
          await projects.ensureKnown();
          const welcome = readWelcomeBack(await projects.welcomeBackOnce());
          if (shouldOfferWelcomeBack(welcome)) {
            await offerWelcomeBack({ client, forms: actionForms, say }, sessionID, welcome);
          } else {
            const snapshot = rec(await client.call("snapshot.get", {}, { timeoutMs: 30_000 }).catch(() => null));
            const discoveryTurns = Number(rec(rec(rec(snapshot.sections).discovery).historySummary).turnCount ?? 0);
            const starter = shouldOfferStarter({ folder, discoveryTurns, alreadyOffered: false });
            if (starter.offer) {
              await offerStarterOnce(client, actionForms, sessionID, async (sid, story) => {
                await speak(sid, await turns.userText(sid, story, `starter-${crypto.randomUUID()}`));
              }, say);
              return;
            }
          }
          // A planning run that stopped is still waiting. Post the same Retry card the failure ended with, in this chat.
          const retry = planningRetryFromResume(await client.call("resume.status", {}, { timeoutMs: 15_000 }).catch(() => null));
          if (retry) {
            await speak(sessionID, await turns.retryOffer(retry.message, "reopen:planning")).catch((error: unknown) => {
              log("open_hook.retry_failed", { error: String(error) });
            });
          }
          // X-Ray does not start on open (owner decision): it runs on `/xray` or a `workspace.scan` request only.
        } catch (error) {
          log("open_hook.failed", { error: String(error) });
        }
      },
    );
    const openFolder = async (sessionID: string): Promise<void> => {
      await openHook.run(sessionID);
      // Not once like the hook above: a build can end while no chat is open, at any time.
      if (client.connected) await live.opened(sessionID);
    };

    // An EF turn or command names this folder's project for the first time: the opening hook runs for that session.
    // A chat of this project that opens joins the project's live planning view, even when the run started elsewhere (B10).
    projects.onSessionOpened = (sessionID) => {
      void rememberChat(storage, ctx.location.directory, sessionID, projects.workItemFor(sessionID)).catch((error: unknown) => log("chat.remember_failed", { error: String(error) }));
      void openFolder(sessionID);
      live.attach(sessionID);
    };

    // Planning failed and nothing has started since: the header says so (the daemon still reports the discovery phase).
    let planningStopped = false;
    const repair = createPlanningRepairModel();
    let repairJson = "";
    client.on("event", (event: HarnessdEvent) => {
      if (!ours(event)) return;
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (event.type === "pipeline.failed") planningStopped = true;
      else if (event.type === "pipeline.plan_preview" || (event.type === "pipeline.stage" && payload.status === "started" && payload.stage !== "discovery")) planningStopped = false;
      repair.apply(event);
      const next = JSON.stringify(repair.block);
      if (next === repairJson) return;
      repairJson = next;
      if (repair.block.passLine === null && repair.block.gaps.length === 0 && repair.block.filesLine === null && repair.block.stopped === null) return;
      void emitEvent("planningRepair", repair.block as unknown as Record<string, unknown>);
    });
    const handlers = createRpcHandlers({
      client,
      projects,
      log,
      directory: ctx.location.directory,
      ensureProject: () => projects.ensureKnown(),
      emitOpenPanel: (panel) => emitEvent("openPanel", { panel, directory: ctx.location.directory }),
      backend: () => (bootProfileDir === undefined ? supervisor.snapshot : withBootStep(supervisor.snapshot, bootProfileDir)),
      retryBackend: () => supervisor.retry(),
      discovery,
      chatTarget: chatTargets,
      onSessionOpen: openFolder,
      onChanged: () => pushStatus(),
      planningStopped: () => planningStopped,
      showPlan: (sessionID) => forms.showPlan(sessionID),
    });
    // The status a window sees also drives the budget park: a new park gets one form, and an unparked budget clears it.
    const currentStatus = async () => {
      const value = await handlers.status();
      // Header and progress lines share the project ledger total (`spentMicroUsd`), not `budget.usdSpent`.
      // Unknown (null) must not become 0. A confirmed ledger zero is a real 0.
      const ledgerUsd = progressSpendUsd(value);
      if (ledgerUsd !== null) lastSpendUsd = ledgerUsd;
      observePark(value);
      return value;
    };
    const observePark = (value: { connected: boolean; projectId: string | null; budget: { parked: boolean; parkedReason: "project_budget" | "daily_spend" | null; usdSpent: number; usdLimit: number | null } }): void => {
      if (!value.connected || value.projectId === null) return;
      for (const sessionID of projects.sessionIDs) {
        if (!value.budget.parked || value.budget.parkedReason === null) {
          forms.clearPark(sessionID);
          continue;
        }
        // The park names this folder's project, so "Wait for reset" pauses that project only.
        const park = {
          reason: value.budget.parkedReason,
          usdSpent: value.budget.usdSpent,
          usdLimit: value.budget.usdLimit,
          projectId: value.projectId,
        };
        void forms.offerPark(sessionID, park).catch((error: unknown) => log("form.park_offer_failed", { error: String(error) }));
      }
    };
    // Overlapping asks share one read, and a late backend is asked less often (S7).
    const reusedStatus = createStatusReuse(currentStatus);
    // Registered at once, and not awaited: the surface answers while the host is still settling its hooks (B6).
    // Setup carries on, so the status pushes, the watchers and the first launch are never held behind the host.
    void Promise.resolve(ctx.rpc.register(EfRpc, {
      status: async () => (await reusedStatus.get()) as never,
      retryDaemon: async () => (await handlers.retryDaemon()) as never,
      retryRun: async (input) => (await handlers.retryRun(input)) as never,
      acceptWarnings: async () => (await handlers.acceptWarnings()) as never,
      snapshot: async () => (await handlers.snapshot()) as never,
      projects: async () => (await handlers.projects()) as never,
      setForeground: async (input) => (await handlers.setForeground(input)) as never,
      openPanel: async (input) => (await handlers.openPanel(input)) as never,
      roleModels: async () => (await handlers.roleModels()) as never,
      setRoleModels: async (input) => (await handlers.setRoleModels(input)) as never,
      buildCrew: async () => (await handlers.buildCrew()) as never,
      setBuildCrew: async (input) => (await handlers.setBuildCrew(input)) as never,
      planningEffort: async () => (await handlers.planningEffort()) as never,
      setPlanningEffort: async (input) => (await handlers.setPlanningEffort(input)) as never,
      setWebLookUp: async (input) => (await handlers.setWebLookUp(input)) as never,
      saveKey: async (input) => (await handlers.saveKey(input)) as never,
      approvePlan: async (input: unknown) => (await handlers.approvePlan(input)) as never,
      buildControl: async (input) => (await handlers.buildControl(input)) as never,
      acceptRecommended: async () => (await handlers.acceptRecommended()) as never,
      setAutopilot: async (input) => (await handlers.setAutopilot(input)) as never,
      setStage: async (input) => (await handlers.setStage(input)) as never,
      setChatTarget: async (input) => (await handlers.setChatTarget(input)) as never,
      permissionAnswer: async (input) => (await handlers.permissionAnswer(input)) as never,
      contextPanel: async () => (await handlers.contextPanel()) as never,
      changeAnswer: async (input) => (await handlers.changeAnswer(input)) as never,
    })).then(
      (registration) => {
        emitter.emit = registration.events.emit as unknown as (name: string, data: Record<string, unknown>) => Promise<void>;
        log("rpc.registered");
      },
      (error: unknown) => log("rpc.register_failed", { error: String(error) }),
    );

    // The header slot follows this folder's status: pushed on connection changes and on events that move it.
    let statusTimer: ReturnType<typeof setTimeout> | undefined;
    const pushStatus = (): void => {
      reusedStatus.changed();
      if (disposed || statusTimer) return;
      statusTimer = setTimeout(() => {
        statusTimer = undefined;
        if (disposed) return;
        void reusedStatus
          .get()
          .then((value) => {
            if (!disposed) return emitEvent("status", value as unknown as Record<string, unknown>);
          })
          .catch((error: unknown) => {
            if (!disposed) log("rpc.status_push_failed", { error: String(error) });
          });
      }, 500);
    };
    client.on("connected", pushStatus);
    // A new daemon (restart, update) or a missed stretch of events: refresh the header and cost now, and say so in the log.
    client.on("resync", () => {
      if (disposed) return;
      log("client.resync_ui_refresh");
      pushStatus();
    });
    client.on("disconnected", () => {
      if (disposed) return;
      pushStatus();
      // harnessd dropped (crash, update, exit): recover now, so a failed restart shows its banner without a user action.
      if (attached) void supervisor.ensureReady().catch(() => undefined);
    });
    client.on("event", (event: HarnessdEvent) => {
      if (ours(event)) coexistence.onDaemonEvent(event);
      if (ours(event) && changesStatus(event)) {
        handlers.projectMoved();
        pushStatus();
      }
      // A new decision card: Autopilot, if it is on, answers what it can (one pass at a time, stops at must-ask).
      if (ours(event) && event.type === "discovery.card") {
        void discovery.continueAutopilot().catch((error: unknown) => log("autopilot.failed", { error: String(error) }));
      }
      // The brownfield pass reports into the newest EF session of this folder.
      if (ours(event) && event.type.startsWith("brownfield.")) {
        const session = projects.sessionIDs.at(-1);
        if (session) void xray.onEvent(event, session).catch((error: unknown) => log("xray.event_failed", { error: String(error) }));
      }
    });

    onBackendChange = pushStatus;
    // While the daemon starts, the header follows the step it is in (S2 step 5).
    let shownStep: string | undefined;
    const stepTimer = setInterval(() => {
      const step = bootProfileDir === undefined ? undefined : withBootStep(supervisor.snapshot, bootProfileDir).step;
      if (step === shownStep) return;
      shownStep = step;
      pushStatus();
    }, 1_000);
    stepTimer.unref?.();

    const needsYou = new NeedsYouWatcher(
      client,
      {
        projectId: () => projects.projectId,
        projectTitle: () => projects.project?.title ?? "EF project",
        sessions: () => projects.sessionIDs,
        busy: () => turns.busy || live.busy(),
        lastTurnEndedAt: () => Math.max(turns.lastTurnEndedAt, live.questionOfferedAt()),
        postSynthetic: (input) => ctx.session.synthetic(input as never),
        emit: (notice) => emitEvent("needsYou", notice as unknown as Record<string, unknown>),
        offerQuestion: async (sessionID, text, card) => {
          const outcome = await turns.questionOffer(text, card);
          await speak(sessionID, outcome);
        },
      },
      log,
    );
    needsYou.start();
    // Shell asks of this folder's build: each card is an Allow once / Deny choice in the session's window bottom.
    const permissionCards = new PermissionCardWatcher(client, {
      projectId: () => projects.projectId,
      emit: (cards) => emitEvent("permissionCards", { projectId: projects.projectId, cards: [...cards] }),
    });
    permissionCards.start();

    log("setup.done", { directory: ctx.location.directory, pipePath: config.pipePath });
    return async () => {
      disposed = true;
      leaveChats(
        ctx.location.directory,
        projects.sessionIDs.map((sessionID) => {
          const workItemId = projects.workItemFor(sessionID);
          return workItemId === undefined ? { sessionID } : { sessionID, workItemId };
        }),
      );
      live.stop();
      ready.stop();
      needsYou.stop();
      permissionCards.stop();
      if (statusTimer) clearTimeout(statusTimer);
      clearInterval(stepTimer);
      supervisor.dispose();
      await client.close().catch(() => undefined);
      log("cleanup");
    };
}

/**
 * Writes `setup.enter` as the very first thing init does, and `setup.failed` (with the stack) before rethrowing anything
 * setup throws (B7). The file is the one the rest of the plugin logs to: EF_PLUGIN_LOG, else the profile's logs folder.
 */
const diagnosedSetup =
  (run: (ctx: PluginSetupContext) => Promise<() => Promise<void>>) =>
  async (ctx: PluginSetupContext): Promise<() => Promise<void>> => {
    const env = process.env;
    const options = (ctx as unknown as { options?: Record<string, unknown> }).options ?? {};
    const value = (input: unknown): string | undefined => (typeof input === "string" && input.length > 0 ? input : undefined);
    const file = value(options.logFile) ?? value(env.EF_PLUGIN_LOG) ?? defaultLogFile(value(options.profileDir) ?? defaultProfileDir(env));
    const early = createFileLog(file);
    early("setup.enter", { directory: (ctx as unknown as { location?: { directory?: unknown } }).location?.directory ?? null });
    try {
      return await run(ctx);
    } catch (error) {
      early("setup.failed", { error: String(error), stack: error instanceof Error ? (error.stack ?? null) : null });
      throw error;
    }
  };

export default Plugin.define({
  id: "ef-harness",
  setup: diagnosedSetup(setupPlugin),
});

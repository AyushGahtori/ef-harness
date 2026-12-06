import path from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { Schema } from "effect";
import { AGENT_ID, PROVIDER_ID, registerBrainProvider, registerEfAgent } from "./agent.js";
import { BRAIN_PACKAGE, HarnessdBrainModel } from "./brain-model.js";
import { registerCommands, statusText } from "./commands.js";
import { resolveConfig } from "./config.js";
import { PlanForms } from "./forms.js";
import { HarnessdClient } from "./harnessd/client.js";
import { ensureHarnessd } from "./harnessd/launch.js";
import { createLog } from "./log.js";
import { ProgressFeed } from "./progress.js";
import { ProjectMap } from "./project-map.js";
import { EfTurns, type Storage } from "./turn.js";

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
    const turns = new EfTurns(client, projects, storage, log);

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
      },
    );
    feed.start();

    await registerBrainProvider(ctx as never, BRAIN_PACKAGE);
    await registerEfAgent(ctx as never);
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
      registerCommands(editor as never, { client, turns, log, ensureProject: (sessionID) => projects.ensureOpen(sessionID), speak }),
    );

    let disposed = false;
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe()) {
          if (disposed) break;
          await forms.onOpenCodeEvent(event).catch((error: unknown) => log("form.event_failed", { error: String(error) }));
        }
      } catch (error) {
        if (!disposed) log("event.watch_failed", { error: String(error) });
      }
    })();

    await ctx.rpc.register(
      {
        id: "ef-harness",
        methods: { status: { input: Schema.Unknown as never, output: Schema.Unknown as never } },
        events: {},
      },
      {
        status: async () =>
          ({
            connected: client.connected,
            pipePath: config.pipePath,
            project: projects.project,
            sequence: client.sequence,
            milestones: feed.milestones.length,
          }) as never,
      },
    );

    log("setup.done", { directory: ctx.location.directory, pipePath: config.pipePath });
    return async () => {
      disposed = true;
      feed.stop();
      await client.close().catch(() => undefined);
      log("cleanup");
    };
  },
});

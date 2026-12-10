import fs from "node:fs";
import { createRequire } from "node:module";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, it } from "vitest";
import { describeContext, pageInDescribe, type DescribeContext, type TestHooks } from "../support/shared-browser.js";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { SwarmPanel } from "../../src/swarm/panel/SwarmPanel.js";
import { GraphTab } from "../../src/swarm/panel/graph/GraphTab.js";
import { initialSwarmState, reduceSwarmState, type PanelTab, type SwarmState } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, scriptedRun, T0 } from "./fixtures.js";

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve("axe-core"), "utf8");
const swarmCss = fs.readFileSync(new URL("../../src/swarm/swarm.css", import.meta.url), "utf8");
const NOW = T0 + 30_000;
const TABS: readonly PanelTab[] = ["overview", "board", "members", "graph", "context"];

function scriptedState(): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
  const events: SwarmEvent[] = scriptedRun().map((item) => item.event);
  state = reduceSwarmState(state, { type: "events", origin: "backfill", items: events.map((event, index) => envelope(index + 1, event)) });
  return reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
}

/** A connected state built from the given events, applied from seq 1. */
function stateOf(events: readonly SwarmEvent[]): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
  state = reduceSwarmState(state, { type: "events", origin: "backfill", items: events.map((event, index) => envelope(index + 1, event)) });
  return reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
}

function panelHtml(state: SwarmState, tab: PanelTab): string {
  const ui = { ...state.ui, activeTab: tab };
  return renderToStaticMarkup(
    h(SwarmPanel, { model: state.model, ui, actions: { select: () => undefined, setTab: () => undefined } }),
  );
}

describe.concurrent("swarm panel axe-core", () => {
  let ctx: DescribeContext;

  beforeAll(async () => {
    ctx = await describeContext();
  });

  for (const tab of TABS) {
    it(`the ${tab} tab passes axe-core with zero serious or critical violations`, async ({ expect, onTestFinished }) => {
      const page = await pageInDescribe(ctx, { onTestFinished });
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${swarmCss}</style></head>` +
          `<body style="background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif;margin:0">` +
          `<div style="width:380px">${panelHtml(scriptedState(), tab)}</div></body></html>`,
      );
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const runtime = globalThis as unknown as {
          axe: {
            run: (
              node: Element,
              options?: { resultTypes?: string[] },
            ) => Promise<{ violations: { id: string; impact: string | null }[] }>;
          };
        };
        const root = document.querySelector(".swarm-panel-inner");
        if (!root) throw new Error("swarm panel root missing");
        const result = await runtime.axe.run(root, { resultTypes: ["violations"] });
        return result.violations
          .filter((item) => item.impact === "serious" || item.impact === "critical")
          .map((item) => `${item.id}:${item.impact ?? "unknown"}`);
      });
      expect(violations).toEqual([]);
    }, 30_000);
  }

  /** Runs axe on the given markup and returns the serious and critical violations, by rule id. */
  async function violationsOf(body: string, hooks: TestHooks): Promise<string[]> {
    const page = await pageInDescribe(ctx, hooks);
    await page.setContent(
      `<!doctype html><html lang="en"><head><style>${swarmCss}</style></head>` +
        `<body style="background:#0b0b0c;color:#ececef;font-family:Inter,sans-serif;margin:0">` +
        `<div style="width:380px"><div class="swarm-panel-inner">${body}</div></div></body></html>`,
    );
    await page.addScriptTag({ content: axeSource });
    return await page.evaluate(async () => {
      const runtime = globalThis as unknown as {
        axe: {
          run: (
            node: Element,
            options?: { resultTypes?: string[] },
          ) => Promise<{ violations: { id: string; impact: string | null }[] }>;
        };
      };
      const root = document.querySelector(".swarm-panel-inner");
      if (!root) throw new Error("swarm panel root missing");
      const result = await runtime.axe.run(root, { resultTypes: ["violations"] });
      return result.violations
        .filter((item) => item.impact === "serious" || item.impact === "critical")
        .map((item) => `${item.id}:${item.impact ?? "unknown"}`);
    });
  }

  const ACTIONS = { select: () => undefined, setTab: () => undefined };

  it("the graph in Mentions mode passes axe-core", async ({ expect, onTestFinished }) => {
    const state = scriptedState();
    const body = renderToStaticMarkup(
      h(GraphTab, { model: state.model, selectedWorkerId: "w-spec", actions: ACTIONS, initialMode: "mentions" }),
    );
    expect(await violationsOf(body, { onTestFinished })).toEqual([]);
  }, 30_000);

  it("the Graph tab while replaying passes axe-core", async ({ expect, onTestFinished }) => {
    const state = reduceSwarmState(scriptedState(), { type: "replaySeek", seq: 40 });
    expect(await violationsOf(panelHtml(state, "graph"), { onTestFinished })).toEqual([]);
  }, 30_000);

  it("the Hive graph with sixty members, in ten threads, passes axe-core", async ({ expect, onTestFinished }) => {
    const events: SwarmEvent[] = Array.from({ length: 10 }, (_, index) => ({
      t: "thread.upserted",
      at: T0,
      thread: { id: `t${String(index)}`, title: `Thread ${String(index)}`, phase: "build", status: "moving", description: "", done: 0, total: 6 },
    }));
    for (let index = 0; index < 60; index += 1) {
      events.push({
        t: "worker.spawned",
        at: T0,
        worker: { id: `w${String(index)}`, handle: `worker-${String(index)}`, hueSlot: index % 10, role: "builder", model: "model-z", threadId: `t${String(index % 10)}` },
      });
    }
    expect(await violationsOf(panelHtml(stateOf(events), "graph"), { onTestFinished })).toEqual([]);
  }, 30_000);
});

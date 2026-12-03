import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createDaemonSnapshot, emptyDiscoverySection } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { DaemonEvent } from "../../src/shell/types.js";

const shells: Array<{ dispose: () => void }> = [];

afterEach(() => {
  for (const shell of shells.splice(0)) shell.dispose();
});

function deliver(client: { deliver: (message: unknown) => void }, events: readonly DaemonEvent[]): void {
  client.deliver({
    jsonrpc: "2.0",
    method: "events.batch",
    params: { stream_epoch: "epoch-1", events },
  });
}

describe("live activity panel", () => {
  it("renders streaming think text, the stage strip, created files, and both themes", () => {
    const connected = createConnectedShell({
      snapshot: createDaemonSnapshot({
        discovery: { ...emptyDiscoverySection(), phase: "architecture" },
        projectInfo: {
          projectId: "proj-live",
          workItemId: "wi-live",
          workspaceDir: "C:\\work\\live",
          title: "Live app",
          phase: "architecture",
          stateDbPath: "C:\\work\\live\\state.db",
          turnCount: 1,
          hasActiveCard: false,
        },
      }),
    });
    shells.push(connected.shell);
    const filePath = "C:\\work\\live\\.ef-harness\\plans\\master-plan.md";
    const events: DaemonEvent[] = [
      stage(1, "discovery", "complete", 2_000),
      stage(2, "spec_expansion", "complete", 3_000),
      stage(3, "research", "complete", 1_000),
      stage(4, "architecture", "started", 0),
      {
        seq: 5,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.started",
        payload: {
          callId: "call-arch",
          projectId: "proj-live",
          stage: "architecture",
          role: "planner",
          feature: null,
          label: "Architecture",
          model: "deepseek-flash",
          reasoningEffort: "max",
          startedAt: 10_000,
        },
      },
      {
        seq: 6,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.delta",
        payload: {
          callId: "call-arch",
          projectId: "proj-live",
          stage: "architecture",
          textDelta: "Split the matching surface into a local deck.",
          elapsedMs: 18_000,
        },
      },
      {
        seq: 7,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.completed",
        payload: {
          callId: "call-arch",
          projectId: "proj-live",
          stage: "architecture",
          role: "planner",
          feature: null,
          model: "deepseek-flash",
          reasoningEffort: "max",
          elapsedMs: 18_000,
          reasoningTokens: 42,
          outputTokens: 10,
          status: "completed",
        },
      },
      stage(8, "architecture", "complete", 18_000),
    ];
    deliver(connected.client, events);
    connected.clock.flush();
    let html = connected.shell.renderHtml();
    expect(html).toContain("Split the matching surface into a local deck.");
    expect(html).toContain("deepseek-flash · max");
    expect(html).toContain("^ Architecture completed");

    const rest: DaemonEvent[] = [
      {
        seq: 9,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.started",
        payload: {
          callId: "call-off",
          projectId: "proj-live",
          stage: "planning",
          role: "planner",
          feature: null,
          label: "Opening review",
          model: "deepseek-flash",
          reasoningEffort: "off",
          startedAt: 20_000,
        },
      },
      {
        seq: 10,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.completed",
        payload: {
          callId: "call-off",
          projectId: "proj-live",
          stage: "planning",
          role: "planner",
          feature: null,
          model: "deepseek-flash",
          reasoningEffort: "off",
          elapsedMs: 1_400,
          reasoningTokens: 0,
          outputTokens: 8,
          status: "completed",
        },
      },
      stage(11, "planning", "complete", 1_400),
      {
        seq: 12,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "artifact.file_created",
        payload: {
          projectId: "proj-live",
          stage: "planning",
          kind: "plan",
          filePath,
          relativePath: ".ef-harness/plans/master-plan.md",
          label: "Master Plan",
          createdAt: 21_000,
        },
      },
      {
        seq: 13,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "artifact.file_created",
        payload: {
          projectId: "proj-live",
          stage: "planning",
          kind: "plan",
          filePath,
          relativePath: ".ef-harness/plans/master-plan.md",
          label: "Master Plan",
          createdAt: 22_000,
        },
      },
    ];
    deliver(connected.client, rest);
    connected.clock.flush();
    html = connected.shell.renderHtml();
    const readinessAt = html.indexOf("discovery-readiness");
    const activityAt = html.indexOf('data-zone="live-activity"');
    expect(readinessAt).toBeGreaterThan(-1);
    expect(activityAt).toBeGreaterThan(readinessAt);
    expect(html).toContain("Completed in");
    expect(html).toContain("1. Discovery");
    expect(html).toContain("2. Spec Expansion");
    expect(html).toContain("3. Research");
    expect(html).toContain("4. Architecture");
    expect(html).toContain("5. All-Waves Planning");
    expect(html).toContain("^ Architecture completed");
    expect(html).toContain("deepseek-flash · max");
    expect(html).toContain("42 tok");
    expect(html).toContain("Opening review completed · 1.4s · deepseek-flash (off)");
    expect(html).toContain("Created files (1)");
    expect(html).toContain(".ef-harness/plans/master-plan.md");
    expect(html).toContain("Copy path");
    expect(html).toContain(`title="${filePath}"`);
    expect(html).toContain('data-theme="light"');
    expect(html).not.toContain("dangerouslySetInnerHTML");

    connected.shell.activate(`copy-file-path:${encodeURIComponent(filePath)}`);
    html = connected.shell.renderHtml();
    expect(html).toContain("Copied");

    connected.shell.activate("toggle-thinking-block:call-arch");
    html = connected.shell.renderHtml();
    expect(html).toContain('data-call-id="call-arch"');
    expect(html).toContain('data-expanded="true"');
    expect(html).toContain("Split the matching surface into a local deck.");
    connected.shell.activate("toggle-thinking-block:call-arch");
    html = connected.shell.renderHtml();
    expect(html).toContain('data-expanded="false"');
    expect(html).not.toContain("Split the matching surface into a local deck.");
    connected.shell.activate("toggle-thinking-block:call-arch");
    expect(connected.shell.renderHtml()).toContain("Split the matching surface into a local deck.");

    connected.shell.activate("theme:dark");
    html = connected.shell.renderHtml();
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain('data-zone="live-activity"');
    expect(html).toContain('data-theme-name="dark"');
    expect(html).toContain("Created files (1)");
    expect(html).toContain("Copied");
    expect(html).toContain(".ef-harness/plans/master-plan.md");

    const css = readFileSync(new URL("../../src/app/shell.css", import.meta.url), "utf8");
    expect(css).toContain('#single-app-shell[data-theme="dark"] [data-zone="live-activity"]');
    expect(css).toContain('#single-app-shell[data-theme="light"] [data-zone="live-activity"]');
    expect(css).toContain("white-space: pre-wrap");
  });

  it("shows a live Thinking header and caps streamed prose", () => {
    const connected = createConnectedShell();
    shells.push(connected.shell);
    deliver(connected.client, [
      stage(1, "architecture", "started", 0),
      {
        seq: 2,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.started",
        payload: {
          callId: "call-live",
          projectId: "proj-live",
          stage: "architecture",
          role: "planner",
          feature: null,
          label: "Architecture",
          model: "deepseek-flash",
          reasoningEffort: "high",
          startedAt: 1_000,
        },
      },
      {
        seq: 3,
        streamEpoch: "epoch-1",
        topic: "activity",
        type: "model.thinking.delta",
        payload: {
          callId: "call-live",
          projectId: "proj-live",
          stage: "architecture",
          textDelta: "y".repeat(40_000),
          elapsedMs: 18_000,
        },
      },
    ]);
    connected.clock.flush();
    const html = connected.shell.renderHtml();
    expect(html).toContain("Architecture · Thinking… 18s");
    expect(html).toContain("⌄");
    expect(html).toContain('data-running="true"');
    const view = connected.shell.viewModel().liveActivity;
    expect(view.thinkingBlocks[0]?.reasoningText).toHaveLength(32_768);
    expect(view.isRunning).toBe(true);
  });
});

function stage(seq: number, name: string, status: string, elapsedMs: number): DaemonEvent {
  return {
    seq,
    streamEpoch: "epoch-1",
    topic: "pipeline",
    type: "pipeline.stage",
    payload: { projectId: "proj-live", stage: name, status, elapsedMs },
  };
}

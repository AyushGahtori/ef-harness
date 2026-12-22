import type { ReactNode } from "react";
import { h, tone } from "./dom.js";
import { liveStageLabel } from "./live-activity-state.js";
import type { LiveActivityViewModel, LiveCreatedFileView, LiveStageView, LiveThinkingBlockView, ShellViewModel } from "./types.js";

const KIND_LABELS: Readonly<Record<string, string>> = {
  spec: "Spec",
  research: "Research",
  architecture: "Architecture",
  feature: "Feature",
  task: "Task",
  plan: "Plan",
  code: "Code",
};

export function LiveActivityPanel(props: { readonly model: ShellViewModel }): ReactNode {
  const { model } = props;
  const activity = model.liveActivity;
  const expanded = activity.timelineExpanded;
  const headline = liveActivityHeadline(activity);
  const caret = expanded ? "⌄" : "^";
  const showCoding =
    activity.stages.some((stage) => stage.stage === "coding" && stage.status !== "pending") ||
    activity.thinkingBlocks.some((block) => block.stage === "coding") ||
    activity.createdFiles.some((file) => file.stage === "coding" || file.kind === "code");

  return h(
    "section",
    {
      "aria-label": "Live activity",
      "data-zone": "live-activity",
      "data-running": headline.pulsing ? "true" : "false",
      "data-expanded": expanded ? "true" : "false",
      "data-theme-name": model.tokens.name,
      ...tone(model.tokens.text, model.tokens.canvas),
    },
    h(
      "button",
      {
        type: "button",
        "data-command": "toggle-activity-timeline",
        "data-role": "activity-header",
        "aria-expanded": expanded ? "true" : "false",
        "aria-label": headline.text,
      },
      headline.pulsing ? h("span", { "data-role": "activity-pulse", "aria-hidden": "true" }) : null,
      h("span", { "data-role": "activity-header-text" }, `${headline.text} ${caret}`),
    ),
    expanded
      ? h(
          "div",
          { "data-role": "activity-body" },
          renderStageStrip(activity, showCoding),
          ...groupedBlocks(activity),
          activity.createdFiles.length > 0 ? renderCreatedFiles(activity.createdFiles, activity.copiedFilePath) : null,
        )
      : null,
  );
}

function renderStageStrip(activity: LiveActivityViewModel, showCoding: boolean): ReactNode {
  const stages = activity.stages.filter((stage) => showCoding || stage.stage !== "coding");
  return h(
    "ol",
    { "data-role": "stage-strip", "aria-label": "Pipeline stages" },
    ...stages.map((stage, index) => renderStagePill(activity, stage, index + 1)),
  );
}

function renderStagePill(activity: LiveActivityViewModel, stage: LiveStageView, index: number): ReactNode {
  const marker = stage.status === "completed" ? "✓" : stage.status === "failed" ? "✕" : stage.status === "running" ? "◉" : "○";
  const detail =
    stage.status === "running"
      ? `${String(liveSeconds(activity, stage, null))}s`
      : stage.status === "completed" || stage.status === "failed"
        ? formatClock(stage.elapsedMs ?? 0)
        : "";
  return h(
    "li",
    {
      "data-role": "stage-pill",
      "data-stage": stage.stage,
      "data-status": stage.status,
    },
    h("span", { "data-role": "stage-marker", "aria-hidden": "true" }, marker),
    h("span", { "data-role": "stage-label" }, `${String(index)}. ${liveStageLabel(stage.stage)}`),
    (stage.attempt ?? 1) > 1 ? h("span", { "data-role": "stage-attempt" }, `attempt ${String(stage.attempt)}`) : null,
    detail.length > 0 ? h("span", { "data-role": "stage-duration" }, detail) : null,
  );
}

function groupedBlocks(activity: LiveActivityViewModel): ReactNode[] {
  const groups: ReactNode[] = [];
  const seen = new Set<string>();
  const ordered = [
    ...activity.stages.map((stage) => stage.stage),
    ...activity.thinkingBlocks.map((block) => block.stage),
  ];
  for (const stage of ordered) {
    if (seen.has(stage)) continue;
    seen.add(stage);
    const blocks = activity.thinkingBlocks.filter((block) => block.stage === stage);
    if (blocks.length === 0) continue;
    const stageState = activity.stages.find((item) => item.stage === stage);
    const status = stageState?.status ?? (blocks.some((block) => block.status === "thinking") ? "running" : "completed");
    const heading =
      status === "running"
        ? `^ ${liveStageLabel(stage)} · Running…`
        : status === "failed"
          ? `^ ${liveStageLabel(stage)} failed`
          : `^ ${liveStageLabel(stage)} completed`;
    const collapsed = activity.collapsedStages[stage] === true;
    groups.push(
      h(
        "section",
        { "data-role": "activity-stage", "data-stage": stage, "data-collapsed": collapsed ? "true" : "false" },
        h(
          "button",
          {
            type: "button",
            "data-command": `toggle-activity-stage:${encodeURIComponent(stage)}`,
            "data-role": "activity-stage-toggle",
            "aria-expanded": collapsed ? "false" : "true",
          },
          heading,
        ),
        collapsed ? null : h("div", { "data-role": "activity-stage-blocks" }, ...blocks.map((block) => renderBlock(activity, block))),
      ),
    );
  }
  return groups;
}

function thinkingHeading(block: LiveThinkingBlockView): string {
  const titleParts = [
    block.feature && !block.label.includes(block.feature) ? block.feature : "",
    block.label && block.label !== "All-Waves Planning" ? block.label : "",
  ].filter((part) => part.length > 0);
  return titleParts.length > 0 ? `^ Think · ${titleParts.join(" · ")}` : "^ Think";
}

function renderBlock(activity: LiveActivityViewModel, block: LiveThinkingBlockView): ReactNode {
  const quiet = block.reasoningEffort === "off" && block.reasoningText.trim().length === 0 && block.status !== "thinking";
  if (quiet) {
    const verb = block.status === "failed" ? "failed" : "completed";
    return h(
      "p",
      { "data-role": "thinking-compact", "data-call-id": block.callId, "data-status": block.status },
      `✓ ${block.label} ${verb} · ${formatClock(block.elapsedMs)} · ${block.model} (${block.reasoningEffort})`,
    );
  }
  const tokens = block.status === "thinking" ? "" : tokenLabel(block);
  const meta = [block.model, block.reasoningEffort].filter((part) => part.length > 0).join(" · ");
  return h(
    "article",
    {
      "data-role": "thinking-block",
      "data-call-id": block.callId,
      "data-status": block.status,
      "data-expanded": block.expanded ? "true" : "false",
    },
    h(
      "button",
      {
        type: "button",
        "data-command": `toggle-thinking-block:${encodeURIComponent(block.callId)}`,
        "data-role": "thinking-toggle",
        "aria-expanded": block.expanded ? "true" : "false",
      },
      h("span", { "data-role": "thinking-caret" }, thinkingHeading(block)),
      h("span", { "data-role": "thinking-meta" }, [meta, formatClock(block.elapsedMs), tokens].filter((part) => part.length > 0).join(" · ")),
    ),
    block.expanded
      ? h(
          "pre",
          {
            "data-role": "thinking-prose",
            "data-call-id": block.callId,
            style: { whiteSpace: "pre-wrap" },
          },
          block.reasoningText,
          block.errorMessage ? `\n${block.errorMessage}` : "",
        )
      : null,
    block.status === "thinking" && (block.outputChars ?? 0) > 0
      ? h(
          "p",
          { "data-role": "thinking-output", "data-call-id": block.callId },
          `Writing structured output… ${((block.outputChars ?? 0) / 1024).toFixed(1)} KB`,
        )
      : null,
  );
}

export function liveActivityHeadline(activity: LiveActivityViewModel): { readonly text: string; readonly pulsing: boolean } {
  const activelyThinking = activity.thinkingBlocks.some((block) => block.status === "thinking");
  const activeBlock = [...activity.thinkingBlocks].reverse().find((block) => block.status === "thinking") ?? null;
  const active = activeStage(activity);
  const autonomousRunning = activity.stages.some((stage) => stage.status === "running" && stage.stage !== "discovery");
  const waitingForInput =
    active?.stage === "discovery" && active.status === "running" && !activelyThinking && !autonomousRunning;
  if (waitingForInput) return { text: "Discovery · Waiting for your input", pulsing: false };
  if (activelyThinking || autonomousRunning) {
    return {
      text: `${liveStageLabel(active?.stage ?? activeBlock?.stage ?? "discovery")} · Thinking… ${String(liveSeconds(activity, active, activeBlock))}s`,
      pulsing: true,
    };
  }
  if (activity.totalElapsedMs > 0) return { text: `Completed in ${formatClock(activity.totalElapsedMs)}`, pulsing: false };
  return { text: "Pipeline", pulsing: false };
}

function renderCreatedFiles(files: readonly LiveCreatedFileView[], copiedFilePath: string | null): ReactNode {
  return h(
    "section",
    { "data-role": "created-files", "aria-label": `Created files (${String(files.length)})` },
    h("h3", { "data-role": "created-files-title" }, `Created files (${String(files.length)})`),
    h(
      "ul",
      { "data-role": "created-file-list" },
      ...files.map((file) => {
        const copied = copiedFilePath === file.filePath;
        return h(
          "li",
          { "data-role": "created-file", "data-kind": file.kind, "data-stage": file.stage },
          h("span", { "data-role": "file-kind" }, KIND_LABELS[file.kind] ?? file.kind),
          h(
            "span",
            { "data-role": "file-path", title: file.filePath },
            file.relativePath,
          ),
          h(
            "button",
            {
              type: "button",
              "data-command": `copy-file-path:${encodeURIComponent(file.filePath)}`,
              "data-role": "copy-file-path",
              "aria-label": copied ? "Copied" : "Copy path",
            },
            copied ? "Copied" : "Copy path",
          ),
        );
      }),
    ),
  );
}

function activeStage(activity: LiveActivityViewModel): LiveStageView | null {
  return (
    activity.stages.find((stage) => stage.status === "running") ??
    [...activity.stages].reverse().find((stage) => stage.status === "completed" || stage.status === "failed") ??
    null
  );
}

function liveSeconds(
  activity: LiveActivityViewModel,
  stage: LiveStageView | null,
  block: LiveThinkingBlockView | null,
): number {
  if (activity.activityNowMs > 0 && stage?.startedAt !== null && stage?.startedAt !== undefined) {
    return Math.max(0, Math.floor((activity.activityNowMs - stage.startedAt) / 1000));
  }
  if (block && block.status === "thinking") return Math.max(0, Math.floor(block.elapsedMs / 1000));
  if (stage?.elapsedMs !== null && stage?.elapsedMs !== undefined) return Math.max(0, Math.floor(stage.elapsedMs / 1000));
  return 0;
}

function tokenLabel(block: LiveThinkingBlockView): string {
  const count = block.reasoningTokens > 0 ? block.reasoningTokens : block.outputTokens;
  if (count <= 0) return "";
  return `${String(count)} tok`;
}

function formatClock(ms: number): string {
  const seconds = Math.max(0, ms / 1000);
  if (seconds < 10) {
    const tenths = Math.round(seconds * 10) / 10;
    if (Math.abs(tenths - Math.round(tenths)) > 0.05) return `${tenths.toFixed(1)}s`;
    return `${String(Math.round(tenths))}s`;
  }
  if (seconds < 60) return `${String(Math.round(seconds))}s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${String(minutes)}m ${String(rest)}s`;
}

import { createElement, type ReactNode } from "react";
import { CenterWorkspaceTabs } from "./center-tabs.js";
import { h, tone } from "./dom.js";
import { CollapsibleInspectorShell } from "./inspector.js";
import { CollapsibleLeftRail } from "./left-rail.js";
import { FixedTopBar } from "./top-bar.js";
import type {
  ChosenForYouEntry,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoverySnapshotSection,
  ShellSlotRegistry,
  ShellViewModel,
} from "./types.js";

export function SingleAppShellView(props: {
  model: ShellViewModel;
  slots: ShellSlotRegistry;
}): ReactNode {
  const { model, slots } = props;
  return h(
    "div",
    {
      id: "single-app-shell",
      "data-phase": model.phase,
      "data-theme": model.tokens.name,
      "data-theme-preference": model.themePreference,
      "data-focus-mode": model.focusMode ? "true" : "false",
      "data-revision": String(model.revision),
      "data-focus-visible": model.keyboardModality ? "true" : "false",
      ...tone(model.tokens.text, model.tokens.canvas),
    },
    createElement(FixedTopBar, { model }),
    h(
      "div",
      { "data-zone": "columns" },
      createElement(CollapsibleLeftRail, { model, slots }),
      h(
        "main",
        {
          "aria-label": "Workspace",
          "data-zone": "center",
          "data-center-width": String(model.layout.centerWidthPx),
          "data-center-height": String(model.layout.centerHeightPx),
          "data-worker-count": String(model.workerCount),
          "data-tab": model.centerTab,
        },
        renderProjectBar(model),
        model.discovery ? renderDiscoveryWorkspace(model, model.discovery) : null,
        createElement(CenterWorkspaceTabs, { model, slots }),
      ),
      createElement(CollapsibleInspectorShell, { model, slots }),
    ),
  );
}

function renderProjectBar(model: ShellViewModel): ReactNode {
  const info = model.projectInfo;
  const projectTitle = info?.title ?? model.project.name;
  const workspaceDir = info?.workspaceDir ?? "";
  const phaseLabel = info?.phase ?? model.discovery?.phase ?? model.phase;
  const providerLabel = model.models?.activeProvider ?? "unconfigured";

  return h(
    "section",
    {
      "aria-label": "Project workspace bar",
      "data-zone": "project-bar",
      ...tone(model.tokens.text, model.tokens.railBg),
    },
    h(
      "div",
      { "data-role": "project-meta" },
      h("strong", { "data-role": "project-title" }, projectTitle),
      workspaceDir.length > 0
        ? h("span", { "data-role": "project-workspace" }, workspaceDir)
        : null,
      h("span", { "data-role": "project-phase" }, `Phase: ${phaseLabel}`),
      h(
        "span",
        { "data-role": "models-spend" },
        `Budget: ${model.modelsSpendSummary} (${providerLabel})`,
      ),
      h(
        "button",
        {
          type: "button",
          "data-command": "toggle-project-picker",
          "aria-expanded": model.projectPickerOpen ? "true" : "false",
          "aria-label": "New project or pick folder",
        },
        "New project / pick folder",
      ),
      h(
        "button",
        {
          type: "button",
          "data-command": "session-clear",
          disabled: model.discoveryBusy ? true : undefined,
          "aria-label": "Clear current session",
        },
        "Clear session",
      ),
    ),
    model.projectPickerOpen
      ? h(
          "form",
          {
            "data-zone": "project-picker-form",
            "aria-label": "Project folder picker",
          },
          h("input", {
            id: "project-workspace-input",
            type: "text",
            "aria-label": "Project folder path",
            placeholder: "Project folder path",
            defaultValue: model.projectWorkspaceDraft,
          }),
          h("input", {
            id: "project-title-input",
            type: "text",
            "aria-label": "Project title",
            placeholder: "Project title (for new project)",
            defaultValue: model.projectTitleDraft,
          }),
          h(
            "button",
            {
              type: "button",
              "data-command": "project-create",
              "aria-label": "Create project",
            },
            "Create project",
          ),
          h(
            "button",
            {
              type: "button",
              "data-command": "project-open",
              "aria-label": "Open project",
            },
            "Open project",
          ),
          h(
            "button",
            {
              type: "button",
              "data-command": "close-project-picker",
              "aria-label": "Cancel project picker",
            },
            "Cancel",
          ),
        )
      : null,
  );
}

function renderDiscoveryWorkspace(
  model: ShellViewModel,
  discovery: DiscoverySnapshotSection,
): ReactNode {
  return h(
    "section",
    {
      "aria-label": "Discovery workspace",
      "data-zone": "discovery-workspace",
      ...tone(model.tokens.text, model.tokens.canvas),
    },
    renderReadinessMeter(model, discovery),
    discovery.currentCard
      ? renderQuestionCard(model, discovery, discovery.currentCard)
      : renderIdleDiscoveryActions(discovery),
    renderChosenForYouSection(model, discovery.chosenForYou),
  );
}

function renderReadinessMeter(
  model: ShellViewModel,
  discovery: DiscoverySnapshotSection,
): ReactNode {
  const { known, canStart } = discovery.readiness;
  const knownPercent =
    known.activeDenominator > 0
      ? Math.min(100, Math.round((known.settledTotal / known.activeDenominator) * 100))
      : 0;
  const openCount = known.openMustAsk + known.openStandard;
  const planReady = model.plan?.status === "ready" || model.planPreview?.available === true;
  const planFailed = model.plan?.status === "rejected";
  const planningRunning = canStart.ready && !planReady && !planFailed;

  const canStartBadge =
    canStart.ready && planReady
      ? tone(model.tokens.greenFg, model.tokens.greenBg)
      : planFailed
        ? tone(model.tokens.redFg, model.tokens.redBg)
        : tone(model.tokens.yellowFg, model.tokens.yellowBg);

  const canStartLabel = !canStart.ready
    ? canStart.disposition === "awaiting_definition"
      ? "Awaiting definition"
      : canStart.disposition === "not_applicable"
        ? "Not applicable"
        : "Blocked"
    : planReady
      ? "Ready"
      : planFailed
        ? "Planning failed — Retry"
        : "Planning in progress...";

  const effectiveReady = canStart.ready && planReady;
  const effectiveDisposition = !canStart.ready
    ? canStart.disposition
    : planReady
      ? "ready"
      : planFailed
        ? "planning_failed"
        : "planning_in_progress";

  const headlineText = planFailed
    ? (model.plan?.error ?? "Planning pipeline failed.")
    : canStart.ready && !planReady
      ? `${canStart.headline} (Running ${model.plan?.stage ?? model.projectInfo?.phase ?? "spec_expansion"}...)`
      : canStart.headline;

  return h(
    "div",
    {
      "data-component": "discovery-readiness",
      "aria-label": "Discovery readiness",
    },
    h(
      "div",
      { "data-role": "readiness-summary" },
      h(
        "span",
        { "data-role": "readiness-known", "data-known-percent": String(knownPercent) },
        `Known ${knownPercent}% (${known.settledTotal}/${known.activeDenominator})`,
      ),
      h(
        "span",
        {
          ...canStartBadge,
          "data-role": "readiness-can-start",
          "data-ready": effectiveReady ? "true" : "false",
          "data-disposition": effectiveDisposition,
          ...(planningRunning ? { "data-planning": "running" } : {}),
        },
        `Can start: ${canStartLabel}`,
      ),
      h("span", { "data-role": "readiness-headline" }, headlineText),
      planFailed
        ? h(
            "button",
            {
              type: "button",
              "data-command": "plan-retry",
              "aria-label": "Retry planning",
            },
            "Retry planning",
          )
        : null,
    ),
    h(
      "div",
      { "data-role": "readiness-counts" },
      `Explicit ${known.explicitCount} · Derived ${known.derivedCount} · Delegated ${known.delegatedCount} · Defaulted ${known.defaultedCount} · Deferred ${known.deferredCount} · Open ${openCount} · Blockers ${known.blockingCount}`,
    ),
    planFailed && (model.plan?.error || model.planMessage)
      ? h(
          "div",
          { role: "alert", "data-role": "planning-error" },
          model.plan?.error ?? model.planMessage,
        )
      : null,
    discovery.autopilotState.enabled || discovery.autopilotState.halted || discovery.autopilotState.badge
      ? h(
          "div",
          { "data-role": "autopilot-status" },
          `Autopilot: ${discovery.autopilotState.enabled ? "On" : "Off"}${
            discovery.autopilotState.halted && discovery.autopilotState.haltReason
              ? ` — ${discovery.autopilotState.haltReason}`
              : ""
          }${discovery.autopilotState.badge ? ` (${discovery.autopilotState.badge})` : ""}`,
        )
      : null,
    canStart.blockers.length > 0
      ? h(
          "ul",
          { "aria-label": "Readiness blockers", "data-role": "readiness-blockers" },
          ...canStart.blockers.map((blocker) =>
            h(
              "li",
              { key: `${blocker.decisionId}-${blocker.kind}`, "data-blocker-kind": blocker.kind },
              `[${blocker.kind}] ${blocker.label} (${blocker.criterionId})`,
            ),
          ),
        )
      : null,
  );
}

function renderIdleDiscoveryActions(discovery: DiscoverySnapshotSection): ReactNode {
  return h(
    "div",
    {
      "data-component": "discovery-idle-actions",
      role: "group",
      "aria-label": "Discovery controls",
    },
    h(
      "button",
      {
        type: "button",
        "data-command": "discovery-accept-recommended",
        "aria-label": "Accept all recommended",
      },
      "Accept all recommended",
    ),
    h(
      "button",
      {
        type: "button",
        "data-command": "discovery-autopilot",
        "aria-pressed": discovery.autopilotState.enabled ? "true" : "false",
        "aria-label": "Autopilot",
      },
      discovery.autopilotState.enabled ? "Pause autopilot" : "Autopilot",
    ),
  );
}

function renderQuestionCard(
  model: ShellViewModel,
  discovery: DiscoverySnapshotSection,
  card: DiscoveryQuestionCard,
): ReactNode {
  const focused: DiscoveryQuestionItem | undefined =
    card.questions.find((q) => q.questionId === model.focusedQuestionId) ?? card.questions[0];
  if (!focused) return renderIdleDiscoveryActions(discovery);

  return h(
    "section",
    {
      "aria-label": "Active question card",
      "data-component": "question-card",
      "data-batch-id": card.batchId,
      "data-question-id": focused.questionId,
      "data-options-version": String(focused.optionsVersion),
      "data-busy": model.discoveryBusy ? "true" : "false",
    },
    model.discoveryError
      ? h("div", { role: "alert", "data-role": "discovery-error" }, model.discoveryError)
      : null,
    model.discoveryBusy
      ? h("div", { role: "status", "data-role": "discovery-saving" }, "Saving answer...")
      : null,
    card.questions.length > 1
      ? h(
          "div",
          { role: "group", "aria-label": "Batch questions", "data-role": "card-batch-tabs" },
          ...card.questions.map((item, index) =>
            h(
              "button",
              {
                key: item.questionId,
                type: "button",
                disabled: model.discoveryBusy,
                "data-command": `discovery-focus:${encodeURIComponent(item.questionId)}`,
                "aria-pressed": item.questionId === focused.questionId ? "true" : "false",
                "aria-label": `Question ${index + 1}: ${item.criterionId}`,
              },
              `${index + 1}. ${item.criterionId}`,
            ),
          ),
        )
      : null,
    h(
      "div",
      { "data-role": "question-header" },
      h("span", { "data-role": "question-criterion" }, focused.criterionId),
      focused.mustAsk ? h("span", { "data-role": "question-must-ask" }, "Must ask") : null,
      focused.rephrased ? h("span", { "data-role": "question-rephrased" }, "Rephrased") : null,
      h("h3", { "data-role": "question-text" }, focused.text),
      focused.whyAsking
        ? h("p", { "data-role": "question-why" }, focused.whyAsking)
        : null,
    ),
    h(
      "div",
      { role: "group", "aria-label": "Question options", "data-role": "question-options" },
      ...focused.options.map((opt) =>
        h(
          "button",
          {
            key: opt.id,
            type: "button",
            disabled: model.discoveryBusy,
            "data-command": `discovery-option:${encodeURIComponent(focused.questionId)}:${String(focused.optionsVersion)}:${encodeURIComponent(opt.id)}`,
            "data-option-id": opt.id,
            "data-recommended": opt.recommended ? "true" : "false",
            "aria-label": opt.recommended ? `${opt.label} (Recommended)` : opt.label,
          },
          opt.recommended ? `${opt.label} (Recommended)` : opt.label,
        ),
      ),
    ),
    h(
      "form",
      {
        "data-zone": "discovery-card-form",
        "data-question-id": focused.questionId,
        "data-options-version": String(focused.optionsVersion),
        "aria-label": "Free-text question answer",
      },
      h("input", {
        id: "discovery-freetext-input",
        type: "text",
        disabled: model.discoveryBusy,
        "aria-label": "Free-text answer",
        "data-question-id": focused.questionId,
        "data-options-version": String(focused.optionsVersion),
        placeholder: "Type your own answer...",
        defaultValue: model.discoveryFreeText,
      }),
      h(
        "button",
        {
          type: "button",
          disabled: model.discoveryBusy,
          "data-command": "discovery-submit-freetext",
          "aria-label": "Submit free-text answer",
        },
        model.discoveryBusy ? "Saving..." : "Submit answer",
      ),
    ),
    h(
      "div",
      { role: "group", "aria-label": "Question card actions", "data-role": "question-actions" },
      h(
        "button",
        {
          type: "button",
          disabled: model.discoveryBusy,
          "data-command": "discovery-accept-recommended",
          "aria-label": "Accept all recommended",
        },
        "Accept all recommended",
      ),
      h(
        "button",
        {
          type: "button",
          disabled: model.discoveryBusy,
          "data-command": "discovery-autopilot",
          "aria-pressed": discovery.autopilotState.enabled ? "true" : "false",
          "aria-label": "Autopilot",
        },
        discovery.autopilotState.enabled ? "Pause autopilot" : "Autopilot",
      ),
      h(
        "button",
        {
          type: "button",
          disabled: model.discoveryBusy,
          "data-command": "discovery-skip-defer",
          "aria-label": "Skip or defer",
        },
        "Skip / Defer",
      ),
      h(
        "button",
        {
          type: "button",
          disabled: model.discoveryBusy,
          "data-command": "discovery-rephrase",
          "aria-label": "Rephrase",
        },
        "Rephrase",
      ),
    ),
  );
}

function renderChosenForYouSection(
  model: ShellViewModel,
  entries: readonly ChosenForYouEntry[],
): ReactNode {
  return h(
    "section",
    {
      "aria-label": "Chosen for you",
      "data-component": "chosen-for-you",
    },
    h(
      "button",
      {
        type: "button",
        "data-command": "toggle-chosen-for-you",
        "aria-expanded": model.chosenForYouOpen ? "true" : "false",
        "aria-controls": "chosen-for-you-list",
        "aria-label": `Chosen for you (${entries.length})`,
      },
      `Chosen for you (${entries.length})`,
    ),
    h(
      "div",
      {
        id: "chosen-for-you-list",
        hidden: model.chosenForYouOpen ? undefined : true,
      },
      entries.length === 0
        ? h("p", { "data-role": "chosen-empty" }, "No delegated or defaulted choices yet.")
        : h(
            "ul",
            { "aria-label": "Delegated choices" },
            ...entries.map((entry) => {
              const editing = model.overrideCriterionId === entry.criterionId;
              return h(
                "li",
                {
                  key: entry.decisionId,
                  "data-criterion-id": entry.criterionId,
                  "data-basis": entry.basis,
                },
                h("strong", {}, `${entry.criterionLabel}: ${entry.value}`),
                h("span", { "data-role": "chosen-basis" }, ` [${entry.basis}]`),
                h("p", { "data-role": "chosen-rationale" }, entry.rationale),
                entry.limits && entry.limits.length > 0
                  ? h("p", { "data-role": "chosen-limits" }, `Limits: ${entry.limits.join("; ")}`)
                  : null,
                h(
                  "button",
                  {
                    type: "button",
                    "data-command": `discovery-override:${encodeURIComponent(entry.criterionId)}`,
                    "aria-label": `Override ${entry.criterionLabel}`,
                  },
                  "Override",
                ),
                editing
                  ? h(
                      "form",
                      {
                        "data-zone": "discovery-override-form",
                        "data-criterion-id": entry.criterionId,
                        "aria-label": `Override ${entry.criterionLabel}`,
                      },
                      h("input", {
                        id: "discovery-override-input",
                        type: "text",
                        "aria-label": `Override value for ${entry.criterionLabel}`,
                        placeholder: "Enter replacement choice...",
                        defaultValue: model.overrideDraft,
                      }),
                      h(
                        "button",
                        {
                          type: "button",
                          "data-command": `discovery-override-submit:${encodeURIComponent(entry.criterionId)}`,
                          "aria-label": `Apply override for ${entry.criterionLabel}`,
                        },
                        "Apply override",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          "data-command": `discovery-override-chat:${encodeURIComponent(entry.criterionId)}`,
                          "aria-label": `Override ${entry.criterionLabel} in chat`,
                        },
                        "Override in chat",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          "data-command": "discovery-override-cancel",
                          "aria-label": "Cancel override",
                        },
                        "Cancel",
                      ),
                    )
                  : null,
              );
            }),
          ),
    ),
  );
}

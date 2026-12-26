import type {
  PlanPreviewSnapshotSection,
  PlanSnapshotSection,
  RuntimeSnapshotSection,
  SteeringSnapshotSection,
  WelcomeBackSnapshotSection,
} from "@ef-harness/shared-contracts";
import { START_CONSENT } from "../shell/start-consent.js";
import { CREW_PRESETS } from "@ef-harness/shared-contracts/vocabularies/runtime.js";
import { escapeHtml } from "./escape.js";

/** Crew presets, canonical casing (see `CREW_PRESETS` in shared-contracts). */
export const PLAN_PRESET_OPTIONS = CREW_PRESETS;

/** Structural subset of `ShellViewModel` that the Spec / Plan surfaces read. */
export interface PlanSurfaceModel {
  readonly plan: PlanSnapshotSection | null;
  readonly planPreview: PlanPreviewSnapshotSection | null;
  readonly runtime: RuntimeSnapshotSection | null;
  readonly steering: SteeringSnapshotSection | null;
  readonly welcomeBack: WelcomeBackSnapshotSection | null;
  readonly planPreset: string;
  readonly planMessage: string;
  readonly buildStartEnabled: boolean;
  readonly sandboxStatus?: { readonly tier: string; readonly provider: string | null; readonly unsandboxedOptIn: boolean } | null;
}

const MAX_LISTED_TASKS = 8;
const MAX_LISTED_HOLDS = 4;
const MAX_LISTED_ROUTES = 3;

/**
 * Spec / Plan surface: the plan preview (crew, cost, wall clock, paperwork cap) with the explicit
 * **Start build** gate, the compiled plan (traceability + exported Markdown/Mermaid files + tasks),
 * plus live runtime and steering status.
 */
export function renderSpecPlanSurface(model: PlanSurfaceModel): string {
  return [
    `<section data-surface="plan-preview" data-testid="ef-plan-preview">${renderPlanPreviewCard(model)}</section>`,
    `<section data-surface="plan-tree">${renderPlanTable(model.plan)}</section>`,
    `<section data-surface="plan-runtime">${renderRuntimeStatus(model.runtime)}${renderSteeringStatus(model.steering)}</section>`,
  ].join("");
}

export function renderPlanPreviewCard(model: PlanSurfaceModel): string {
  const preview = model.planPreview;
  if (!preview || !preview.available) {
    if (model.plan?.status === "rejected") {
      const errorText = model.planMessage.length > 0 ? model.planMessage : (model.plan.error ?? "Planning pipeline failed.");
      return [
        `<h2>Plan preview</h2>`,
        `<p data-plan-error="true" role="alert">Planning failed (${escapeHtml(model.plan.stage)}): ${escapeHtml(errorText)}</p>`,
        `<button type="button" data-command="plan-retry">Retry planning</button>`,
      ].join("");
    }
    if (model.plan?.status === "running") {
      return `<h2>Plan preview</h2><p data-plan-running="true" role="status">Planning in progress (${escapeHtml(model.plan.stage)})…</p>`;
    }
    return `<h2>Plan preview</h2><p data-plan-empty="true" role="status">No plan yet. Finish discovery to build the plan preview.</p>`;
  }
  const approved = preview.approved && !preview.waitingForExplicitStart;
  const presets = PLAN_PRESET_OPTIONS.map((preset) => {
    const selected = preset.toLowerCase() === (preview.preset ?? model.planPreset).toLowerCase();
    return `<button type="button" data-command="plan-preset:${preset}" aria-pressed="${selected ? "true" : "false"}">${preset}</button>`;
  }).join("");
  const crew = Object.entries(preview.estimatedCrewCounts)
    .filter(([, count]) => count > 0)
    .map(([level, count]) => `<li>${escapeHtml(level)}: ${String(count)}</li>`)
    .join("");
  const needsSandboxOptIn =
    model.sandboxStatus?.tier === "none" && !model.sandboxStatus.unsandboxedOptIn;
  const sandboxWarning = needsSandboxOptIn
    ? `<p data-role="sandbox-opt-in-warning" role="alert">No isolated sandbox backend detected on this host (Windows/no Docker). Enable unsandboxed local execution to run acceptance checks &amp; builds: <button type="button" data-command="sandbox-opt-in">Allow Unsandboxed Build (Local Dev)</button></p>`
    : "";
  const startButton = approved
    ? `<p data-plan-approved="true" role="status">Approved. The build coordinator has the start signal.</p>`
    : `<button type="button" data-testid="ef-start-build" data-command="plan-approve-start"${model.buildStartEnabled && !needsSandboxOptIn ? "" : " disabled"}>Start build</button>` +
      `<p data-start-consent="true">${escapeHtml(START_CONSENT)}</p>` +
      `<button type="button" data-command="plan-approve-start-noinstall"${model.buildStartEnabled && !needsSandboxOptIn ? "" : " disabled"}>Start without installing</button>`;
  return [
    `<h2>Plan preview</h2>`,
    `<p data-plan-message="true" role="status">${escapeHtml(model.planMessage.length > 0 ? model.planMessage : preview.message)}</p>`,
    sandboxWarning,
    `<div role="group" aria-label="Crew preset">${presets}</div>`,
    `<dl data-plan-facts="true">`,
    `<dt>Tasks</dt><dd>${String(preview.taskCount)}</dd>`,
    `<dt>Peak workers</dt><dd>${preview.peakWorkers === null ? "unknown" : String(preview.peakWorkers)}</dd>`,
    `<dt>Planned cost</dt><dd>${escapeHtml(preview.plannedCostLabel ?? "unknown")}</dd>`,
    `<dt>Wall clock</dt><dd>${escapeHtml(preview.wallClockLabel ?? "unknown")}</dd>`,
    `<dt>Paperwork cap</dt><dd>${preview.paperworkCapPercent === null ? "unknown" : `${String(preview.paperworkCapPercent)}%`}</dd>`,
    `</dl>`,
    crew.length > 0 ? `<ul aria-label="Estimated crew">${crew}</ul>` : "",
    productSummaryHtml(preview),
    reviewNotesHtml(preview.reviewNotes ?? []),
    startButton,
  ].join("");
}

function reviewNotesHtml(notes: readonly string[]): string {
  if (notes.length === 0) return "";
  const more = notes.length > 5 ? `<p>And ${String(notes.length - 5)} more.</p>` : "";
  return `<h3>Weaker parts of this plan</h3><ul>${notes.slice(0, 5).map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul>${more}`;
}

function productSummaryHtml({ product }: PlanPreviewSnapshotSection): string {
  if (!product) return "";
  const list = (title: string, lines: readonly string[]): string =>
    lines.length === 0 ? "" : `<h3>${title}</h3><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
  return [
    list("What your change does", product.changes ?? []),
    list("What version 1 does", product.version1),
    list("Comes later", product.later.map((item) => `${item.title}. ${item.reason}`)),
    list("What EF assumed", product.assumptions.map((item) => (item.ifWrong === "" ? item.text : `${item.text} If not: ${item.ifWrong}`))),
    product.assumptions.length === 0 ? "" : "<p>Tell me if one of these is wrong.</p>",
  ].join("");
}

export function renderPlanTable(plan: PlanSnapshotSection | null): string {
  if (!plan) {
    return `<h2>Plan</h2><p data-plan-empty="true" role="status">No compiled plan yet.</p>`;
  }
  const traceability =
    plan.traceabilityPassed === null
      ? "unknown"
      : plan.traceabilityPassed
        ? "every requirement has a task and an independent check"
        : "traceability gaps block the build";
  const files =
    plan.exportedFiles.length === 0
      ? `<p data-plan-files="empty">No Markdown or Mermaid plan files exported yet.</p>`
      : `<ul aria-label="Exported plan files">${plan.exportedFiles
          .map((file) => `<li><code>${escapeHtml(file)}</code></li>`)
          .join("")}</ul>`;
  const features = plan.features
    .map((feature) => `<li>${escapeHtml(feature.title)}${feature.dependsOn.length > 0 ? ` <span data-depends-on>after ${feature.dependsOn.map(escapeHtml).join(", ")}</span>` : ""}</li>`)
    .join("");
  const shownTasks = plan.tasks.slice(0, MAX_LISTED_TASKS);
  const hiddenCount = plan.tasks.length - shownTasks.length;
  const tasks = shownTasks
    .map(
      (task) =>
        `<li data-task="${escapeHtml(task.taskId)}" data-band="${escapeHtml(task.band)}">${escapeHtml(task.title)} <span data-level>${escapeHtml(task.level)}</span> <span data-scope>${task.writeScope.map(escapeHtml).join(", ")}</span></li>`,
    )
    .join("");
  return [
    `<h2>Plan</h2>`,
    `<p data-plan-status="${escapeHtml(plan.status)}" data-plan-stage="${escapeHtml(plan.stage)}" role="status">`,
    `${escapeHtml(plan.status)}${plan.planId === null ? "" : ` · ${escapeHtml(plan.planId)}`}`,
    `</p>`,
    `<p data-traceability="${plan.traceabilityPassed === true ? "pass" : plan.traceabilityPassed === false ? "fail" : "unknown"}">Traceability: ${escapeHtml(traceability)}</p>`,
    plan.error === null ? "" : `<p data-plan-error role="alert">${escapeHtml(plan.error)}</p>`,
    files,
    features.length > 0 ? `<ul aria-label="Planned features">${features}</ul>` : "",
    tasks.length > 0 ? `<ol aria-label="Planned tasks">${tasks}</ol>` : "",
    hiddenCount > 0 ? `<p data-plan-more="true">${String(hiddenCount)} more tasks in the compiled plan.</p>` : "",
  ].join("");
}

export function renderRuntimeStatus(runtime: RuntimeSnapshotSection | null): string {
  if (!runtime) return `<p data-runtime="unknown">Runtime: not probed yet.</p>`;
  const probe = runtime.probe;
  const label =
    runtime.activeRuntime === "opencode"
      ? `Engine${probe?.version ? ` ${probe.version}` : ""}`
      : runtime.activeRuntime === "worker-loop"
        ? "@ef-harness/worker-loop fallback"
        : "no coding runtime";
  const sessions = runtime.activeSessions.length;
  return [
    `<p data-runtime="${escapeHtml(runtime.activeRuntime)}" data-fallback="${runtime.fallbackActive ? "true" : "false"}">`,
    `Runtime: ${escapeHtml(label)}`,
    sessions > 0 ? ` · ${String(sessions)} active session${sessions === 1 ? "" : "s"}` : "",
    `</p>`,
    runtime.fallbackNotice === null
      ? ""
      : `<p data-runtime-notice role="status">${escapeHtml(runtime.fallbackNotice)}</p>`,
  ].join("");
}

export function renderSteeringStatus(steering: SteeringSnapshotSection | null): string {
  if (!steering || (steering.activeHolds.length === 0 && steering.recentRoutes.length === 0)) {
    return `<p data-steering="idle">Steering: no held work.</p>`;
  }
  const holds = steering.activeHolds
    .slice(0, MAX_LISTED_HOLDS)
    .map(
      (hold) =>
        `<li data-hold-task="${escapeHtml(hold.taskId)}">${escapeHtml(hold.taskId)}: ${escapeHtml(hold.summary.length > 0 ? hold.summary : hold.reason)}</li>`,
    )
    .join("");
  const routes = steering.recentRoutes
    .slice(-MAX_LISTED_ROUTES)
    .map(
      (route) =>
        `<li data-route-status="${escapeHtml(route.status)}">${escapeHtml(route.text.slice(0, 120))}${route.reply === null ? "" : ` → ${escapeHtml(route.reply.slice(0, 120))}`}</li>`,
    )
    .join("");
  return [
    `<p data-steering="active" data-paused="${steering.pausedBySteering ? "true" : "false"}">Steering: ${String(steering.activeHolds.length)} held task${steering.activeHolds.length === 1 ? "" : "s"}</p>`,
    holds.length > 0 ? `<ul aria-label="Held tasks">${holds}</ul>` : "",
    routes.length > 0 ? `<ul aria-label="Recent steering messages">${routes}</ul>` : "",
  ].join("");
}

/**
 * Welcome-back gate. Reopening a project never resumes work on its own: the reconciled summary is
 * shown first and the build stays paused until an explicit `build.resume`.
 */
export function renderWelcomeBackPanel(welcomeBack: WelcomeBackSnapshotSection | null): string {
  if (!welcomeBack || !welcomeBack.showWelcome) return "";
  const list = (items: readonly string[], label: string): string =>
    items.length === 0 ? "" : `<ul aria-label="${escapeHtml(label)}">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  const resume = `data-command="build-resume:Resume"`;
  const paused = `data-command="build-resume:Stay Paused"`;
  const review = `data-command="build-resume:Review changes first"`;
  return [
    `<section data-surface="welcome-back" data-gate="${escapeHtml(welcomeBack.gatePhase)}" role="dialog" aria-label="Welcome back">`,
    `<h2>Welcome back to ${escapeHtml(welcomeBack.projectName)}</h2>`,
    `<p>Last active ${escapeHtml(welcomeBack.lastActiveLabel)}.</p>`,
    welcomeBack.folderMissing
      ? `<p data-folder-missing role="alert">The project folder is missing. Restore it before resuming.</p>`
      : "",
    list(welcomeBack.whereWeLeftOff, "Where we left off"),
    list(welcomeBack.whatChanged, "What changed"),
    list(welcomeBack.readyLines, "Ready to run"),
    welcomeBack.activeBuildWork
      ? `<p data-interrupted-tasks="${welcomeBack.interruptedTaskIds.length}">An interrupted build is waiting for your decision.</p>`
      : `<p>No build is running.</p>`,
    `<div role="group" aria-label="Resume options">`,
    `<button type="button" ${resume}>Resume</button>`,
    `<button type="button" ${paused}>Stay paused</button>`,
    `<button type="button" ${review}>Review changes first</button>`,
    `</div>`,
    `</section>`,
  ].join("");
}

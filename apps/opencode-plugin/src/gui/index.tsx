/** @jsxImportSource solid-js */
import { Command, ComposerPill, MenuItem, Panel, Plugin, SettingsPage, Slot, usePanel, type Context, type PanelTab } from "@opencode/plugin/gui";
import { Schema } from "effect";
import { createEffect, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import type { SelectTarget } from "../chat-target.js";
import { EfRpc, PANELS, type EfContextPanel, type EfStatus, type PanelId, type ProjectStageId } from "../rpc.js";
import { EfEmbeds } from "./contract.js";
import { EfContextSection } from "./context-panel.js";
import { applySelectEvent, chatChipPillView, folderForProject, WindowChatTarget } from "./chat-target-state.js";
import { DictationController, speechRecognitionFactory } from "./dictation.js";
import { dictationStatusView } from "./dictation-status.js";
import { errorText } from "./error-text.js";
import { keyOutcomeText } from "./key-outcome.js";
import { askStatusUntilAnswered, createStatusFollow } from "./status-retry.js";
import { permissionAnswerInput, permissionCardRow, readPermissionCards, type PermissionCardInput, type PermissionDecision } from "./permission-cards.js";
import { main } from "./main.js";
import { focusOrOpenPanel, openConnect, panelRequestTargetsWindow } from "./panel-open.js";
import { STAGE_WHAT_CHANGES, stageChipLabel, stageRows } from "./stage-picker.js";
import { watchHostTheme } from "./theme-colors.js";
import { levelRows, readPlanningEffort, THINKING_HELP, thinkingChipLabel, type PlanningEffortView, type PlanningStageId } from "./thinking-picker.js";
import { createPaintCache, paintCacheKey, readPaintCache, type RestoredPaint } from "./paint-cache.js";
import {
  acceptPillView,
  autopilotPillView,
  headerView,
  PLAN_ACCEPT_WARNINGS_ACTION,
  PLAN_RETRY_ACTION,
  readPlanningRepair,
  layoutBanners,
  modelGate,
  notification,
  PANEL_TITLES,
  pillView,
  projectBadgeLine,
  readNotice,
  readOpenPanel,
  readRoles,
  readStatus,
  CREW_AGENTS,
  CREW_EFFORTS,
  CREW_LEVELS,
  readCrew,
  withLevel,
  type CrewView,
  ROLE_LABELS,
  type BannerItem,
  type PlanningRepairBlock,
  worstBackend,
} from "./view-model.js";

// The sidebar.project slot is added by the EF OpenCode fork (kit patch F14, packages/plugin/src/gui/builtin.ts). The
// stock SlotMap does not declare it, so the plugin declares the input the row passes (see F14 for its fields).
declare module "@opencode/plugin/gui" {
  interface SlotMap {
    "sidebar.project": {
      readonly directory: string;
      readonly projectId: string | undefined;
      readonly title: string;
    };
    // The side panel's top strip (kit patch F27, packages/plugin/src/gui/registries.ts): a panel body's owning plugin and tab.
    "session.panel.top": SlotMap["session.panel.end"] & {
      readonly plugin: string;
      readonly tab: PanelTab;
    };
  }
}

/** The owning plugin of OpenCode's built-in Context tab: its id in packages/gui-plugins/src/renderer.ts. */
const CONTEXT_TAB_PLUGIN = "context";

/**
 * The EF plugin's window part (fusion plan section 7, `src/gui/index.tsx`). Thin on purpose (plan risk table: the GUI
 * API is experimental): every EF surface is the unchanged renderer in an embed, and every action goes through the
 * plugin's server part (`EfRpc`), which acts on the folder's EF project.
 *
 * - Side panels: Office, Board, Canvas, Spec / Plan, Preview, Ship, Diagnostics and All projects.
 * - `session.header` slot: the folder's status, restored from the last live status until harnessd answers (P0.3.2).
 * - `window.bottom` slot: the backend failure banner with Retry (P0.3.3), the "Connect a model to start" gate
 *   (P1.1.1) and the budget park notice.
 * - Composer pill: the model team and spend; it opens the EF settings page.
 * - EF settings page: a model per harnessd role, and the API key hand-off into harnessd's vault.
 * - Needs-you notices become desktop notifications; a session switch makes its EF project harnessd's foreground.
 */

const PANEL_ICONS = {
  center: "workspace",
  office: "workspace",
  board: "checklist",
  canvas: "dot-grid",
  "spec-plan": "file-document",
  preview: "monitor",
  ship: "cloud-upload",
  diagnostics: "speed-test",
  projects: "sessions-stack",
  xray: "magnifying-glass",
  combination: "flask",
  swarm: "split",
  connections: "models",
} as const satisfies Record<PanelId, string>;

const SETTINGS_PAGE = "ef-harness";
const KEY_PROVIDERS = ["deepseek", "anthropic", "openai", "openrouter", "gemini"] as const;
/** How long a status change waits before it is written to the paint cache. */
const PAINT_DEBOUNCE_MS = 500;
/** How often the gate re-asks OpenCode for its host models while no usable model exists. */
const GATE_POLL_MS = 4_000;

function rpc(ctx: Context) {
  // Read the client where it is called: OpenCode gives a new one after its server restarts.
  return ctx.client.rpc(EfRpc);
}

function at(directory: string) {
  return { location: { directory } };
}

/** Each folder's EF status, filled by `status` calls and kept current by the server part's `status` events. */
function createStatusStore(ctx: Context, onLive: (status: EfStatus) => void) {
  const [byFolder, setByFolder] = createSignal<Readonly<Record<string, EfStatus>>>({});
  const asked = new Set<string>();
  const put = (directory: string, value: EfStatus | undefined): void => {
    if (!value) return;
    setByFolder((current) => ({ ...current, [directory]: value }));
    if (value.connected) onLive(value);
    follow(directory, value);
  };
  // The folder has no plugin instance yet, or it is busy: ask again, bounded (B7, B8, status-retry.ts). A status event fills it in too.
  const refresh = (directory: string): Promise<void> =>
    askStatusUntilAnswered({
      ask: async () => readStatus(await rpc(ctx).status({}, at(directory))),
      put: (value) => put(directory, value),
      // The status RPC does not boot a folder's location; a location-scoped request does.
      boot: () => void ctx.client.model.list({ types: ["chat"], location: { directory } }).catch(() => undefined),
      schedule: (run, delayMs) => void setTimeout(run, delayMs),
    });
  const follow = createStatusFollow(
    (directory) => void refresh(directory),
    (run, delayMs) => void setTimeout(() => ctx.signal.aborted || run(), delayMs),
  );
  rpc(ctx).events.on("status", (event) => put(event.location.directory, readStatus(event.data)), { signal: ctx.signal });
  return {
    get(directory: string | undefined): EfStatus | undefined {
      if (!directory) return undefined;
      if (!asked.has(directory)) {
        asked.add(directory);
        void refresh(directory);
      }
      return byFolder()[directory];
    },
    /** Every folder's last status, so the window-level banner can read a backend failure from any folder. */
    all(): readonly EfStatus[] {
      return Object.values(byFolder());
    },
    refresh,
  };
}

type PaintStore = { readonly value: { readonly cache: unknown } | undefined; set(next: { cache: unknown }): void };

/**
 * The paint cache (P0.3.2): the last live status of each folder, in window storage. The store is per folder, and the
 * value is read only after it loads; until then the header shows "starting", never a blank.
 */
function createPaintStore(ctx: Context) {
  const stores = new Map<string, PaintStore>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const storeFor = (directory: string): PaintStore => {
    const key = paintCacheKey(directory);
    let store = stores.get(key);
    if (!store) {
      store = ctx.storage.store(key, { schema: Schema.Struct({ cache: Schema.Unknown }), initial: { cache: null } }) as PaintStore;
      stores.set(key, store);
    }
    return store;
  };
  return {
    restored(directory: string | undefined): RestoredPaint | undefined {
      if (!directory) return undefined;
      return readPaintCache(storeFor(directory).value?.cache, directory, Date.now());
    },
    remember(status: EfStatus, roles: Readonly<Record<string, string>>): void {
      const cache = createPaintCache(status, roles, Date.now());
      if (!cache) return;
      const directory = status.directory;
      clearTimeout(pending.get(directory));
      pending.set(
        directory,
        setTimeout(() => {
          pending.delete(directory);
          storeFor(directory).set({ cache });
        }, PAINT_DEBOUNCE_MS),
      );
    },
  };
}

function createRoleStore(ctx: Context) {
  const [roles, setRoles] = createSignal<Readonly<Record<string, string>>>({});
  let loaded = false;
  const load = async (directory?: string): Promise<void> => {
    try {
      setRoles(readRoles(await rpc(ctx).roleModels({}, directory ? at(directory) : undefined)));
      loaded = true;
    } catch {
      loaded = false;
    }
  };
  return {
    roles(directory?: string): Readonly<Record<string, string>> {
      if (!loaded) {
        loaded = true;
        void load(directory);
      }
      return roles();
    },
    async save(next: Record<string, string>, directory?: string): Promise<void> {
      const answer = await rpc(ctx).setRoleModels({ roles: next }, directory ? at(directory) : undefined);
      setRoles(readRoles(answer));
    },
  };
}

/** Who builds: read when the settings page opens, saved as the person changes it. */
function createCrewStore(ctx: Context) {
  const [crew, setCrew] = createSignal<CrewView>({ levels: {} });
  let loaded = false;
  return {
    crew(directory?: string): CrewView {
      if (!loaded) {
        loaded = true;
        void rpc(ctx)
          .buildCrew({}, directory ? at(directory) : undefined)
          .then((answer) => setCrew(readCrew(answer)))
          .catch(() => {
            loaded = false;
          });
      }
      return crew();
    },
    async save(next: CrewView, directory?: string): Promise<void> {
      setCrew(readCrew(await rpc(ctx).setBuildCrew({ crew: next }, directory ? at(directory) : undefined)));
    },
  };
}

/** The thinking level of each planning stage (architecture, planning, task): read once, then kept as the person changes it. */
function createThinkingStore(ctx: Context) {
  const [view, setView] = createSignal<PlanningEffortView | null>(null);
  let loaded = false;
  const load = async (directory?: string): Promise<void> => {
    try {
      setView(readPlanningEffort(await rpc(ctx).planningEffort({}, directory ? at(directory) : undefined)));
      loaded = true;
    } catch {
      loaded = false;
    }
  };
  return {
    view(directory?: string): PlanningEffortView | null {
      if (!loaded) {
        loaded = true;
        void load(directory);
      }
      return view();
    },
    async set(stage: PlanningStageId, effort: string | null, directory?: string): Promise<void> {
      const answer = await rpc(ctx).setPlanningEffort({ stage, effort }, directory ? at(directory) : undefined);
      setView(readPlanningEffort(answer) ?? view());
    },
    async setWebLookUp(on: boolean, directory?: string): Promise<void> {
      const answer = await rpc(ctx).setWebLookUp({ on }, directory ? at(directory) : undefined);
      setView(readPlanningEffort(answer) ?? view());
    },
  };
}

/**
 * The host (OpenCode) models usable by EF, per folder. Undefined until the first answer, so the gate waits.
 * Polled while the gate's condition holds, so a model connected in OpenCode clears the gate without a reload.
 */
function createHostModelStore(ctx: Context) {
  const [counts, setCounts] = createSignal<Readonly<Record<string, number>>>({});
  const load = async (directory: string): Promise<void> => {
    try {
      const list = await ctx.client.model.list({ types: ["chat"], location: { directory } });
      const hosts = list.data.filter((model) => model.providerID !== "ef-harness").length;
      setCounts((current) => ({ ...current, [directory]: hosts }));
    } catch {
      // Left unknown: the gate keeps waiting rather than showing on a failed read.
    }
  };
  return {
    count(directory: string | undefined): number | undefined {
      return directory ? counts()[directory] : undefined;
    },
    load,
  };
}

/** The EF panel content: the embed that shows this surface of this folder's EF project. */
function EmbedPanel(props: { ctx: Context; panel: PanelId; directory: () => string; status: () => EfStatus | undefined }): JSX.Element {
  const frame = usePanel();
  const [embed, setEmbed] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const projectId = (): string | null => props.status()?.projectId ?? null;
  createEffect(() => {
    const request = { panel: props.panel, projectId: projectId(), theme: props.ctx.appearance.mode() };
    if (!props.ctx.desktop) {
      setError("EF panels need the desktop app.");
      return;
    }
    props.ctx
      .main(EfEmbeds)
      .open(request)
      .then((id) => {
        setEmbed(id);
        setError(undefined);
      })
      .catch((cause: unknown) => setError(errorText(cause)));
  });
  return (
    <props.ctx.embeds.View id={embed()} visible={frame.visible()} page={`${props.panel}:${projectId() ?? "-"}`} class="h-full w-full">
      <Show when={error()}>
        <p style={{ padding: "16px" }}>{error()}</p>
      </Show>
    </props.ctx.embeds.View>
  );
}

/** The chip's popover: the full label (the chip itself shows a shortened one) and the × that stops talking about it. */
function ChatTargetMenu(props: { target: SelectTarget; onClear: () => void }): JSX.Element {
  return (
    <div data-ef-chat-target-menu style={{ display: "flex", gap: "8px", "align-items": "flex-start", padding: "4px 8px", "max-width": "360px" }}>
      <span title={`Talking about: ${props.target.label}`} style={{ flex: 1, "overflow-wrap": "anywhere" }}>
        {`Talking about: ${props.target.label}`}
      </span>
      <button type="button" aria-label="Stop talking about this" title="Stop talking about this" onClick={props.onClear}>
        ×
      </button>
    </div>
  );
}

/** A small, slow spinner for the one calm launch state. Its keyframes ship with it, so no stylesheet is needed. */
function Spinner(): JSX.Element {
  return (
    <>
      <style>{"@keyframes ef-spin { to { transform: rotate(360deg); } }"}</style>
      <span
        aria-hidden="true"
        data-ef-spinner
        style={{
          display: "inline-block",
          width: "9px",
          height: "9px",
          "margin-right": "6px",
          "vertical-align": "middle",
          "border-radius": "50%",
          border: "1.5px solid currentColor",
          "border-top-color": "transparent",
          opacity: 0.6,
          animation: "ef-spin 1.2s linear infinite",
        }}
      />
    </>
  );
}

function PlanningRepairStrip(props: { view: PlanningRepairBlock; onAction: (actionId: string) => void }): JSX.Element {
  const view = props.view;
  return (
    <div data-ef-repair style={{ display: "flex", "flex-direction": "column", gap: "2px", "font-size": "12px", "line-height": "1.35", opacity: 0.9, "white-space": "normal" }}>
      <Show when={view.passLine}>
        <div data-ef-repair-pass>{view.passLine}</div>
      </Show>
      <Show when={view.gapsSummary}>
        <details data-ef-repair-gaps>
          <summary>{view.gapsSummary}</summary>
          <For each={view.gaps}>{(gap) => <div data-ef-repair-gap={gap.gapId}>{gap.line}</div>}</For>
        </details>
      </Show>
      <Show when={view.filesLine}>
        <div data-ef-repair-files>{view.filesLine}</div>
      </Show>
      <Show when={view.stopped}>
        {(stopped) => (
          <div data-ef-repair-stop style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
            <span style={{ flex: "1 1 12rem" }}>{stopped().text}</span>
            <button type="button" data-ef-action={stopped().retry.actionId} disabled={!stopped().retry.enabled} onClick={() => props.onAction(stopped().retry.actionId)}>
              {stopped().retry.label}
            </button>
            <button type="button" data-ef-action={stopped().accept.actionId} disabled={!stopped().accept.enabled} onClick={() => props.onAction(stopped().accept.actionId)}>
              {stopped().accept.label}
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}

function HeaderStatus(props: { line: () => string; kind: () => string; busy: () => boolean; compact: () => boolean }): JSX.Element {
  return (
    <span data-ef-status data-ef-status-kind={props.kind()} data-testid={props.kind() === "restored" ? "ef-restored-from" : undefined} title={props.line()} style={{ "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis", opacity: 0.8 }}>
      <Show when={props.busy() && !props.compact()}>
        <Spinner />
      </Show>
      {props.compact() ? "EF" : props.line()}
    </span>
  );
}

/** The window-bottom strip: a backend failure or retry, the model gate, or the budget park. Never a blank screen. */
function BannerStrip(props: { items: () => readonly BannerItem[]; retrying: () => boolean; onAction: (item: BannerItem) => void }): JSX.Element {
  return (
    <Show when={props.items().length > 0}>
      <div data-ef-banners style={{ display: "flex", "flex-direction": "column", gap: "4px", padding: "6px 12px" }}>
        <For each={props.items()}>
          {(item) => (
            <div data-ef-banner={item.id} data-testid={item.action === "connect" ? "ef-connect-gate" : undefined} data-tone={item.tone} role={item.tone === "danger" ? "alert" : "status"} style={{ display: "flex", gap: "12px", "align-items": "center" }}>
              <span style={{ flex: 1, overflow: "hidden", "text-overflow": "ellipsis" }}>
                <Show when={item.busy === true}>
                  <Spinner />
                </Show>
                <strong>{item.title}.</strong> <Show when={item.detail.length > 0}><span style={{ opacity: 0.85 }}>{item.detail}</span></Show>
              </span>
              <Show when={item.action !== "none"}>
                <button
                  type="button"
                  data-ef-action={item.action}
                  disabled={(item.action === "retry" || item.action === "retry_run" || item.action === "show_plan") && props.retrying()}
                  onClick={() => props.onAction(item)}
                >
                  {item.action === "show_plan" ? "Resume" : item.action === "retry" || item.action === "retry_run" ? (props.retrying() ? "Retrying…" : "Retry") : item.action === "connect" ? "Connect a model" : "Open EF Center"}
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

function PermissionCardStrip(props: {
  cards: () => readonly PermissionCardInput[];
  onAnswer: (card: PermissionCardInput, decision: PermissionDecision) => void;
}): JSX.Element {
  return (
    <Show when={props.cards().length > 0}>
      <div data-ef-permission-cards style={{ display: "flex", "flex-direction": "column", gap: "4px", padding: "6px 12px" }}>
        <For each={props.cards()}>
          {(card) => {
            const row = permissionCardRow(card);
            return (
              <div data-ef-permission={row.requestId} data-testid="ef-perm-card" role="status" style={{ display: "flex", gap: "12px", "align-items": "center" }}>
                <span style={{ flex: 1, overflow: "hidden", "text-overflow": "ellipsis" }}>
                  <strong>{row.title}.</strong> <code>{row.command}</code>
                </span>
                <For each={row.buttons}>
                  {(button) => (
                    <button type="button" data-ef-permission-decision={button.decision} data-testid={button.decision === "allow" ? "ef-perm-allow" : undefined} onClick={() => props.onAnswer(card, button.decision)}>
                      {button.label}
                    </button>
                  )}
                </For>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

function SettingsView(props: {
  ctx: Context;
  roles: ReturnType<typeof createRoleStore>;
  thinking: ReturnType<typeof createThinkingStore>;
  directory: () => string | undefined;
  refreshStatus: (directory: string) => void;
}): JSX.Element {
  const { ctx } = props;
  const [models, setModels] = createSignal<ReadonlyArray<{ value: string; label: string }>>([]);
  const [saving, setSaving] = createSignal(false);
  const [provider, setProvider] = createSignal<(typeof KEY_PROVIDERS)[number]>("deepseek");
  const [rawKey, setRawKey] = createSignal("");
  const [keyOutcome, setKeyOutcome] = createSignal<string>();
  void (async () => {
    try {
      const directory = props.directory();
      const list = await ctx.client.model.list({ types: ["chat"], ...(directory ? { location: { directory } } : {}) });
      const seen = new Set<string>();
      const options: Array<{ value: string; label: string }> = [];
      for (const model of list.data) {
        if (model.providerID === "ef-harness") continue;
        const hostValue = `opencode:${model.providerID}/${model.modelID}`;
        if (!seen.has(hostValue)) {
          seen.add(hostValue);
          options.push({ value: hostValue, label: `${model.name} (Host subscription: ${model.providerID})` });
        }
        if ((KEY_PROVIDERS as readonly string[]).includes(model.providerID) && !seen.has(model.modelID)) {
          seen.add(model.modelID);
          options.push({ value: model.modelID, label: `${model.name} (${model.providerID} API key)` });
        }
      }
      setModels(options);
    } catch {
      setModels([]);
    }
  })();
  const options = () => [{ value: "", label: "Provider default" }, ...models()];
  const choose = (role: string, model: string): void => {
    const next = { ...props.roles.roles(props.directory()) };
    if (model.length === 0) delete next[role];
    else next[role] = model;
    setSaving(true);
    props.roles
      .save(next, props.directory())
      .then(() => {
        const directory = props.directory();
        if (directory) props.refreshStatus(directory);
      })
      .catch((cause: unknown) => ctx.toast.show({ title: "EF model not saved", description: errorText(cause), variant: "error" }))
      .finally(() => setSaving(false));
  };
  const crew = createCrewStore(ctx);
  const saveCrew = (next: CrewView): void => {
    void crew
      .save(next, props.directory())
      .catch((cause: unknown) => ctx.toast.show({ title: "Build settings not saved", description: errorText(cause), variant: "error" }));
  };
  const saveKey = (): void => {
    const key = rawKey().trim();
    if (key.length === 0) return;
    const directory = props.directory();
    rpc(ctx)
      .saveKey({ provider: provider(), rawKey: key }, directory ? at(directory) : undefined)
      .then((answer) => {
        setKeyOutcome(keyOutcomeText(answer));
        if (directory) props.refreshStatus(directory);
      })
      .catch((cause: unknown) => setKeyOutcome(`not saved: ${errorText(cause)}`))
      .finally(() => setRawKey(""));
  };
  return (
    <ctx.ui.SettingsLayout title="EF Harness" description="Which model each part of the EF team uses, and the API key it uses.">
      <ctx.ui.SettingsSection title="Model per role">
        <For each={ROLE_LABELS}>
          {(row) => (
            <ctx.ui.SettingsRow id={`ef-role-${row.role}`} title={row.label} description={row.hint}>
              <ctx.ui.Select
                label={row.label}
                options={options()}
                value={props.roles.roles(props.directory())[row.role] ?? ""}
                disabled={saving()}
                onChange={(value) => choose(row.role, value)}
              />
            </ctx.ui.SettingsRow>
          )}
        </For>
      </ctx.ui.SettingsSection>
      <ctx.ui.SettingsSection title="Build" footer={<span>Words typed after /build change these too. A level with no model uses the Workers model above.</span>}>
        <ctx.ui.SettingsRow id="ef-build-agents" title="Coding agents at once" description="Fewer run when free memory is low: one more for each 1 GB above 4 GB free.">
          <ctx.ui.Select
            label="Coding agents at once"
            options={CREW_AGENTS}
            value={String(crew.crew(props.directory()).maxAgents ?? "")}
            onChange={(value) => {
              const { maxAgents: _, ...rest } = crew.crew(props.directory());
              saveCrew(value ? { ...rest, maxAgents: Number(value) } : rest);
            }}
          />
        </ctx.ui.SettingsRow>
        <For each={CREW_LEVELS}>
          {(row) => (
            <ctx.ui.SettingsRow id={`ef-build-${row.level}`} title={row.label}>
              <ctx.ui.Select
                label={`${row.label} model`}
                options={[{ value: "", label: "Same as Workers" }, ...models()]}
                value={crew.crew(props.directory()).levels[row.level]?.model ?? ""}
                onChange={(value) => saveCrew(withLevel(crew.crew(props.directory()), row.level, "model", value))}
              />
              <ctx.ui.Select
                label={`${row.label} thinking`}
                options={CREW_EFFORTS}
                value={crew.crew(props.directory()).levels[row.level]?.effort ?? ""}
                onChange={(value) => saveCrew(withLevel(crew.crew(props.directory()), row.level, "effort", value))}
              />
            </ctx.ui.SettingsRow>
          )}
        </For>
      </ctx.ui.SettingsSection>
      <ctx.ui.SettingsSection title="Planning">
        <ctx.ui.SettingsRow
          id="ef-web-lookup"
          title="Look things up on the web while planning"
          description="Your AI provider's search gets only the kind of product and common words for it, never your own text. 1 cent per search, at most 3 each time, plus the model's tokens."
        >
          <ctx.ui.Select
            label="Look things up on the web while planning"
            options={[{ value: "on", label: "On" }, { value: "off", label: "Off" }]}
            value={props.thinking.view(props.directory())?.webLookUp === false ? "off" : "on"}
            onChange={(value) =>
              void props.thinking
                .setWebLookUp(value === "on", props.directory())
                .catch((cause: unknown) => ctx.toast.show({ title: "Setting not saved", description: errorText(cause), variant: "error" }))
            }
          />
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
      <ctx.ui.SettingsSection title="API key" footer={<span>The key goes straight into the EF vault on this computer. It is never shown again.</span>}>
        <ctx.ui.SettingsRow id="ef-key-provider" title="Provider">
          <ctx.ui.Select
            label="Provider"
            options={KEY_PROVIDERS.map((value) => ({ value, label: value }))}
            value={provider()}
            onChange={(value) => setProvider(value)}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow id="ef-key" title="Key" description={keyOutcome() ? `Last save: ${keyOutcome()}` : undefined}>
          <ctx.ui.TextInput label="API key" type="password" value={rawKey()} onInput={setRawKey} onSubmit={saveKey} />
          <ctx.ui.Button variant="contrast" class="shrink-0 whitespace-nowrap" onClick={saveKey} disabled={rawKey().trim().length === 0}>
            Save key
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  );
}

export function setup(ctx: Context): void {
  const roles = createRoleStore(ctx);
  const thinking = createThinkingStore(ctx);
  const paint = createPaintStore(ctx);
  const hostModels = createHostModelStore(ctx);
  const statuses = createStatusStore(ctx, (status) => paint.remember(status, roles.roles(status.directory)));
  const [repairByFolder, setRepairByFolder] = createSignal<Readonly<Record<string, PlanningRepairBlock>>>({});
  rpc(ctx).events.on(
    "planningRepair",
    (event) => {
      const block = readPlanningRepair(event.data);
      if (!block) return;
      setRepairByFolder((current) => ({ ...current, [event.location.directory]: block }));
    },
    { signal: ctx.signal },
  );
  const current = () => ctx.sessions.current();
  const repairAction = (directory: string, actionId: string): void => {
    const sessionID = current()?.id;
    if (actionId === PLAN_RETRY_ACTION) {
      void rpc(ctx)
        .retryRun({ sessionID }, at(directory))
        .catch((error: unknown) => ctx.toast.show({ title: "That did not start", description: errorText(error), variant: "error" }));
      return;
    }
    if (actionId !== PLAN_ACCEPT_WARNINGS_ACTION) return;
    void rpc(ctx)
      .acceptWarnings({}, at(directory))
      .then((result) => {
        const body = result && typeof result === "object" ? (result as { accepted?: unknown; triggered?: unknown; message?: unknown }) : {};
        if (body.accepted === true || body.triggered === true) {
          ctx.toast.show({ title: typeof body.message === "string" ? body.message : "Accepted with warnings" });
          return;
        }
        ctx.toast.show({ title: "Accept with warnings was not applied", description: "The backend has no handler for it yet.", variant: "error" });
      })
      .catch((error: unknown) => ctx.toast.show({ title: "Accept with warnings was not applied", description: errorText(error), variant: "error" }));
  };
  const panelKey = (panel: PanelId): string => `${ctx.id}:${panel}`;
  /** Whether EF Center is open for this session: its own status pill and banner then speak for the backend. */
  const centerOpen = (session: ReturnType<typeof current> | undefined): boolean =>
    session !== undefined && ctx.layout.state(panelKey("center"), session) !== "closed";
  const [retrying, setRetrying] = createSignal(false);
  // The saved plans this window has shown in a chat (B8): the banner then reads "Plan shown in chat" for that session.
  const [shownPlans, setShownPlans] = createSignal<Readonly<Record<string, true>>>({});
  const planKey = (directory: string, sessionID: string | undefined): string => `${directory}\u0000${sessionID ?? ""}`;

  // Canvas and Preview pointing (P1.3): the held target, kept in step with the server part's copy of it.
  const [chatVersion, setChatVersion] = createSignal(0);
  const chatTarget = new WindowChatTarget({
    point: async (directory, target) => {
      await rpc(ctx).setChatTarget({ target }, at(directory));
    },
    clear: async (directory) => {
      await rpc(ctx).setChatTarget({ target: null }, at(directory));
    },
  });
  chatTarget.subscribe(() => setChatVersion((version) => version + 1));
  // Dictation into the composer (P1.3): the host's speech API when it has one; no button otherwise.
  const [dictationVersion, setDictationVersion] = createSignal(0);
  const dictation = new DictationController({
    create: speechRecognitionFactory(globalThis as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  dictation.subscribe(() => setDictationVersion((version) => version + 1));
  /** The folder of an EF project (see `folderForProject`), for a pointed-at target's embed. */
  const directoryForProject = (projectId: string | null): string | undefined =>
    folderForProject(projectId, current()?.directory, statuses.all());

  // `sessionID` is the session that asked (`/reef`): only the window showing it acts (panel-open.ts).
  const openPanel = (panel: PanelId, directory?: string, sessionID?: string): boolean => {
    const session = current();
    const targets = panelRequestTargetsWindow(
      { directory: directory ?? null, sessionID: sessionID ?? null },
      { sessionID: session?.id ?? null, directory: session?.directory ?? null },
    );
    if (!session || !targets) return false;
    // An open panel is focused, not added a second time (panel-open.ts).
    focusOrOpenPanel(ctx.layout, panelKey(panel), session);
    return true;
  };
  const openSettings = (): void => ctx.layout.settings(SETTINGS_PAGE);

  // Tabs are cached by id so a session switch does not render their labels again.
  const tabs = new Map<PanelId, PanelTab>();
  const tabFor = (panel: PanelId): PanelTab => {
    let tab = tabs.get(panel);
    if (!tab) {
      tab = { id: panel, title: PANEL_TITLES[panel], closable: "hover" };
      tabs.set(panel, tab);
    }
    return tab;
  };
  ctx.add(Panel, {
    id: "surfaces",
    region: "side",
    wide: true,
    list: (input) => input.open.filter((id): id is PanelId => (PANELS as readonly string[]).includes(id)).map(tabFor),
    render: (props) => (
      <EmbedPanel
        ctx={ctx}
        panel={props.tab.id as PanelId}
        directory={() => props.session.directory}
        status={() => statuses.get(props.session.directory)}
      />
    ),
  });

  // Single unified New Tab menu entry: `EF Center` hosts all EF surfaces (Canvas, Office, Board, Spec/Plan, Preview,
  // Ship, Diagnostics, All Projects, X-Ray, Combination, Reef, and Connections) inside one clean dashboard tab.
  ctx.add(MenuItem, () => {
    const session = current();
    const isOpen =
      session !== undefined &&
      PANELS.some((panel) => ctx.layout.state(panelKey(panel), session) !== "closed");
    return {
      menu: "session.panel" as const,
      id: "open-ef-center",
      title: "EF Center",
      icon: "workspace" as const,
      order: 100,
      ...(isOpen ? { opened: true } : {}),
      run: () => void openPanel("center"),
    };
  });

  for (const panel of PANELS) {
    ctx.add(Command, {
      id: `open-${panel}`,
      title: panel === "center" ? "EF: Open EF Center" : `EF: Open ${PANEL_TITLES[panel]}`,
      group: "EF Harness",
      section: "navigation",
      run: () => {
        if (!openPanel(panel)) ctx.toast.show({ title: "Open a session first", variant: "error" });
      },
    });
  }
  ctx.add(Command, {
    id: "settings",
    title: "EF: Model settings",
    group: "EF Harness",
    run: () => ctx.layout.settings(SETTINGS_PAGE),
  });

  // Header: the live status once harnessd answers; before that, the restored one; never a blank.
  ctx.add(Slot, {
    at: "session.header",
    render: (input) => {
      const directory = (): string => input.session.directory;
      const view = () => headerView({ live: statuses.get(directory()), restored: paint.restored(directory()) });
      const repair = () => repairByFolder()[directory()];
      return (
        <div data-ef-header style={{ display: "flex", "flex-direction": "column", gap: "2px", "min-width": "0" }}>
          <HeaderStatus line={() => view().text} kind={() => view().kind} busy={() => view().busy === true} compact={() => input.compact || (view().kind === "starting" && centerOpen(input.session))} />
          <Show when={input.compact ? undefined : repair()}>
            {(block) => <PlanningRepairStrip view={block()} onAction={(actionId) => repairAction(directory(), actionId)} />}
          </Show>
        </div>
      );
    },
  });

  // The EF section at the top of OpenCode's Context tab (kit patch F27 adds the slot). Only that tab's panel in an EF
  // session shows it; any other tab or session renders nothing, so the stock Context tab is unchanged there.
  ctx.add(Slot, {
    at: "session.panel.top",
    render: (input) => {
      if (input.plugin !== CONTEXT_TAB_PLUGIN || input.tab.id !== "main") return undefined;
      return (
        <EfContextSection
          directory={() => input.session.directory}
          status={() => statuses.get(input.session.directory)}
          restored={() => paint.restored(input.session.directory)?.status}
          load={async (directory) => (await rpc(ctx).contextPanel({}, at(directory))) as EfContextPanel}
          openFile={(file) => ctx.links.open({ href: file, session: input.session, exact: true })}
          openPanel={(command) => {
            if (!ctx.commands.run(command)) ctx.toast.show({ title: "That panel is not available in this window" });
          }}
          answer={async (directory, criterionId, freeText) => {
            await rpc(ctx).changeAnswer({ criterionId, freeText }, at(directory));
            void statuses.refresh(directory);
          }}
        />
      );
    },
  });

  // Banners (layoutBanners decides where): a failed or retrying launch with Retry is window-level, so it shows with no
  // EF session open; the model gate and the budget park belong to the current session's project.
  const bannerItems = (): BannerItem[] => {
    // Every folder with an OpenCode session is asked once for its status, so a backend failure anywhere is seen.
    for (const ref of ctx.sessions.list()) statuses.get(ref.location?.directory);
    const directory = current()?.directory;
    const status = directory ? statuses.get(directory) : undefined;
    const layout = layoutBanners({
      backends: statuses.all().map((value) => value.backend),
      session: status
        ? {
            gate: modelGate({ status, hostModels: hostModels.count(directory) }) === "gate",
            budget: status.budget,
            stopped: status.stopped ?? null,
            planShown: shownPlans()[planKey(directory ?? "", current()?.id)] === true,
            planOnly: status.phase === "plan_only",
          }
        : undefined,
      now: Date.now(),
    });
    return [...layout.window, ...layout.session];
  };
  const onBannerAction = (item: BannerItem): void => {
    if (item.action === "retry_run" || item.action === "show_plan" || item.action === "focus_plan") {
      const folder = current()?.directory;
      if (!folder) return;
      const sessionID = current()?.id;
      const showPlan = item.action !== "retry_run";
      setRetrying(true);
      void rpc(ctx)
        .retryRun({ sessionID, showPlan }, at(folder))
        .then((result) => {
          const body = result && typeof result === "object" ? (result as { triggered?: unknown; alreadyShown?: unknown; message?: unknown }) : {};
          if (!showPlan) {
            const message = typeof body.message === "string" && body.message.trim().length > 0 ? body.message : undefined;
            if (body.triggered === false) {
              ctx.toast.show({ title: "Planning did not restart", ...(message ? { description: message } : {}), variant: "error" });
            } else if (message) {
              ctx.toast.show({ title: "Retrying planning", description: message, variant: "default" });
            }
            return;
          }
          // The plan is in this chat now (posted by this click, or already there): the banner says so, and a repeat click
          // only points at it. One click, one form (B8).
          setShownPlans((shown) => ({ ...shown, [planKey(folder, sessionID)]: true }));
          if (body.alreadyShown === true) {
            ctx.toast.show({ title: "The plan is already in this chat", description: "It is above in this chat.", variant: "default" });
          }
        })
        .catch((error: unknown) => ctx.toast.show({ title: "That did not start", description: errorText(error), variant: "error" }))
        .finally(() => {
          setRetrying(false);
          void statuses.refresh(folder);
        });
      return;
    }
    // The model settings page holds no spending limit: EF Center does.
    if (item.action === "budget") {
      if (!openPanel("center")) ctx.toast.show({ title: "Open a session first", variant: "error" });
      return;
    }
    if (item.action === "connect") {
      openConnect(openPanel, openSettings);
      return;
    }
    if (item.action !== "retry") {
      openSettings();
      return;
    }
    const directory = current()?.directory;
    setRetrying(true);
    void rpc(ctx)
      .retryDaemon({}, directory ? at(directory) : undefined)
      .catch(() => undefined)
      .finally(() => setRetrying(false));
  };
  // Shell asks of the current build: the server sends the waiting set; a click answers one and the set shrinks when the
  // daemon confirms (build.permission_decided), or at once when the daemon refuses an ask that already ended.
  const [permissionCards, setPermissionCards] = createSignal<PermissionCardInput[]>([]);
  rpc(ctx).events.on(
    "permissionCards",
    (event) => {
      setPermissionCards(readPermissionCards(event.data));
    },
    { signal: ctx.signal },
  );
  const answerCard = (card: PermissionCardInput, decision: PermissionDecision): void => {
    const directory = current()?.directory;
    void rpc(ctx)
      .permissionAnswer(permissionAnswerInput(card, decision), directory ? at(directory) : undefined)
      .catch((error: unknown) => {
        setPermissionCards(permissionCards().filter((item) => item.requestId !== card.requestId));
        ctx.toast.show({ title: "That command is no longer waiting for an answer", description: errorText(error), variant: "error" });
      });
  };
  ctx.add(Slot, {
    at: "window.bottom",
    render: () => (
      <>
        {/* Not drawn: the walk script reads it to know when the backend start is over. */}
        <span hidden data-ef-backend-state={worstBackend(statuses.all().map((value) => value.backend))?.state ?? ""} />
        <BannerStrip items={() => (centerOpen(current()) ? bannerItems().filter((item) => item.id !== "backend") : bannerItems())} retrying={retrying} onAction={onBannerAction} />
        <PermissionCardStrip cards={permissionCards} onAnswer={answerCard} />
      </>
    ),
  });

  // The chip above the composer: "Talking about: <label>". Its popover holds the full label and the × that clears it.
  const shownTarget = (directory: string | undefined, projectId: string | null | undefined) => {
    chatVersion();
    return chatTarget.shownFor(directory, projectId ?? null);
  };
  ctx.add(ComposerPill, {
    id: "ef-chat-target",
    show: (input) => {
      const target = shownTarget(input.session.directory, statuses.get(input.session.directory)?.projectId);
      if (!target) return undefined;
      return chatChipPillView(target);
    },
    menu: (input) => {
      const target = shownTarget(input.session.directory, statuses.get(input.session.directory)?.projectId);
      if (!target) return <span />;
      return (
        <ChatTargetMenu
          target={target}
          onClear={() => {
            chatTarget.clear();
            input.close();
          }}
        />
      );
    },
  });

  // The dictation button: words go into the draft at the cursor. It never sends; with no speech API it is not shown.
  ctx.add(ComposerPill, {
    id: "ef-dictate",
    show: (input) => {
      dictationVersion();
      const view = dictationStatusView(dictation.state(), dictation.supported());
      if (!view) return undefined;
      return {
        label: view.label,
        icon: "outline-audio",
        ...(view.tone ? { tone: view.tone } : {}),
        title: view.title,
        run: () => dictation.toggle((text) => input.screen.composer.insert(text)),
      };
    },
  });

  ctx.add(ComposerPill, {
    id: "team",
    show: (input) => {
      const status = statuses.get(input.session.directory);
      if (!status || status.projectId === null) return undefined;
      const view = pillView(status, roles.roles(input.session.directory));
      return {
        label: view.label,
        icon: "models",
        ...(view.tone ? { tone: view.tone } : {}),
        title: "EF model team and budget",
        run: openSettings,
      };
    },
  });

  // The discovery controls (MUST 2-4). Each one is a harnessd call through the server part, for this window's folder.
  const acceptRecommended = async (directory: string): Promise<void> => {
    try {
      const result = (await rpc(ctx).acceptRecommended({}, at(directory))) as { text?: unknown };
      const message = typeof result.text === "string" ? result.text : "Recommended answers accepted.";
      void ctx.attention.notify({ title: "EF Harness", message, id: `ef-accept-${Date.now().toString(36)}` });
    } catch (error) {
      void ctx.attention.notify({ title: "EF Harness", message: `Accept did not go through: ${errorText(error)}`, id: `ef-accept-${Date.now().toString(36)}` });
    }
    void statuses.refresh(directory);
  };
  const setAutopilot = async (directory: string, enabled: boolean): Promise<void> => {
    await rpc(ctx).setAutopilot({ enabled }, at(directory)).catch(() => undefined);
    void statuses.refresh(directory);
  };
  const setStage = async (directory: string, stage: ProjectStageId): Promise<void> => {
    await rpc(ctx).setStage({ stage }, at(directory)).catch(() => undefined);
    void statuses.refresh(directory);
  };

  ctx.add(ComposerPill, {
    id: "ef-accept",
    show: (input) => {
      const status = statuses.get(input.session.directory);
      if (!status || status.projectId === null || !status.discovery) return undefined;
      const view = acceptPillView(status.discovery);
      return {
        label: view.label,
        icon: "checklist",
        ...(view.tone ? { tone: view.tone } : {}),
        title: "Accept every recommended answer in the open batch. Must-ask questions stay open for you.",
        run: () => void acceptRecommended(input.session.directory),
      };
    },
  });

  ctx.add(ComposerPill, {
    id: "ef-autopilot",
    show: (input) => {
      const status = statuses.get(input.session.directory);
      if (!status || status.projectId === null || !status.discovery) return undefined;
      const view = autopilotPillView(status.discovery);
      const enabled = status.discovery.autopilot.enabled;
      return {
        label: view.label,
        icon: "speed-test",
        ...(view.tone ? { tone: view.tone } : {}),
        title: "Autopilot answers routine questions until discovery is done, and stops at must-ask ones. Turning it off stops it before its next decision.",
        run: () => void setAutopilot(input.session.directory, !enabled),
      };
    },
  });

  // The stage picker: each stage explains itself in one line, the current one has a check mark, and the popup says what
  // a change does (stage-picker.ts). The menu reads the live stage, so it follows a change made while it is open.
  ctx.add(ComposerPill, {
    id: "ef-stage",
    show: (input) => {
      const status = statuses.get(input.session.directory);
      if (!status || status.projectId === null) return undefined;
      return {
        label: stageChipLabel(status.discovery),
        icon: "models",
        title: `Project stage. ${STAGE_WHAT_CHANGES}`,
      };
    },
    menu: (input) => {
      const directory = input.session.directory;
      const current = () => statuses.get(directory)?.discovery?.stage ?? null;
      return (
        <div data-slot="ef-stage-menu" style={{ display: "flex", "flex-direction": "column", gap: "6px", padding: "4px", "max-width": "360px" }}>
          <div style={{ "font-weight": "600" }}>Project stage</div>
          <div style={{ opacity: 0.8, "font-size": "12px" }}>{STAGE_WHAT_CHANGES}</div>
          <For each={stageRows(current())}>
            {(row) => (
              <button
                type="button"
                data-stage={row.id}
                aria-current={row.current ? "true" : undefined}
                onClick={() => {
                  input.close();
                  void setStage(directory, row.id);
                }}
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  "align-items": "flex-start",
                  gap: "2px",
                  padding: "6px 8px",
                  "text-align": "left",
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  color: "inherit",
                }}
              >
                <span style={{ "font-weight": row.current ? "600" : "400" }}>
                  {row.current ? "✓ " : ""}
                  {row.label}
                </span>
                <span style={{ opacity: 0.75, "font-size": "12px" }}>{row.line}</span>
              </button>
            )}
          </For>
        </div>
      );
    },
  });

  // The thinking selector: how hard architecture, planning and task writing think. Each stage opens its own list of levels,
  // with a check on the one in use and a "Default" mark (thinking-picker.ts). The change applies to the next model call.
  ctx.add(ComposerPill, {
    id: "ef-thinking",
    show: (input) => {
      if (!statuses.get(input.session.directory)) return undefined;
      return {
        label: thinkingChipLabel(thinking.view(input.session.directory)),
        icon: "models",
        title: `Planning thinking. ${THINKING_HELP}`,
      };
    },
    menu: (input) => {
      const directory = input.session.directory;
      const [open, setOpen] = createSignal<PlanningStageId | null>(null);
      const rowStyle = {
        display: "flex",
        "justify-content": "space-between",
        "align-items": "center",
        gap: "12px",
        padding: "6px 8px",
        "text-align": "left",
        background: "transparent",
        border: "none",
        cursor: "pointer",
        color: "inherit",
        width: "100%",
      } as const;
      return (
        <div data-slot="ef-thinking-menu" style={{ display: "flex", "flex-direction": "column", gap: "2px", padding: "4px", "max-width": "340px" }}>
          <div style={{ "font-weight": "600", padding: "0 8px" }}>Planning thinking</div>
          <div style={{ opacity: 0.8, "font-size": "12px", padding: "0 8px 6px" }}>{THINKING_HELP}</div>
          <Show when={thinking.view(directory)} fallback={<div style={{ opacity: 0.7, padding: "6px 8px" }}>Loading…</div>}>
            {(view) => (
              <For each={view().stages}>
                {(stage) => (
                  <>
                    <button
                      type="button"
                      data-stage={stage.stage}
                      aria-expanded={open() === stage.stage ? "true" : "false"}
                      onClick={() => setOpen(open() === stage.stage ? null : stage.stage)}
                      style={rowStyle}
                    >
                      <span>{stage.label}</span>
                      <span style={{ opacity: 0.8 }}>
                        {levelRows(stage, view().levels).find((row) => row.current)?.label ?? stage.effort} {open() === stage.stage ? "⌄" : "›"}
                      </span>
                    </button>
                    <Show when={open() === stage.stage}>
                      <div style={{ opacity: 0.75, "font-size": "12px", padding: "0 8px 4px" }}>{stage.line}</div>
                      <For each={levelRows(stage, view().levels)}>
                        {(row) => (
                          <button
                            type="button"
                            data-level={row.level}
                            aria-current={row.current ? "true" : undefined}
                            onClick={() => {
                              input.close();
                              void thinking.set(stage.stage, row.isDefault ? null : row.level, directory).catch(() => undefined);
                            }}
                            style={{ ...rowStyle, "padding-left": "20px" }}
                          >
                            <span style={{ "font-weight": row.current ? "600" : "400" }}>{row.label}</span>
                            <span style={{ opacity: 0.75, "font-size": "12px" }}>
                              {row.isDefault ? "Default " : ""}
                              {row.current ? "✓" : ""}
                            </span>
                          </button>
                        )}
                      </For>
                    </Show>
                  </>
                )}
              </For>
            )}
          </Show>
        </div>
      );
    },
  });

  // Project badges (MUST 7). The badge sits on each project row of the home sidebar, through the sidebar.project slot
  // that the EF fork adds (F14). A build without that slot never mounts the sidebar badge, so the session location menu
  // keeps the badge as its fallback. Both read the same live status for the project's directory.
  const [sidebarBadgeCount, setSidebarBadgeCount] = createSignal(0);
  const projectBadge = (directory: string) => {
    const line = (): string | null => {
      const status = statuses.get(directory);
      if (!status || status.projectId === null) return null;
      return projectBadgeLine({ phase: status.phase, workers: status.workers, needsYou: status.needsYou });
    };
    return <span data-slot="ef-project-badge">{line() ?? ""}</span>;
  };
  ctx.add(Slot, {
    at: "sidebar.project",
    render: (input) => {
      setSidebarBadgeCount((count) => count + 1);
      onCleanup(() => setSidebarBadgeCount((count) => count - 1));
      return projectBadge(input.directory);
    },
  });
  ctx.add(Slot, {
    at: "session.location.menu",
    render: (input) => <Show when={sidebarBadgeCount() === 0}>{projectBadge(input.session.directory)}</Show>,
  });

  ctx.add(SettingsPage, {
    id: SETTINGS_PAGE,
    title: "EF Harness",
    icon: "models",
    entries: [
      { id: SETTINGS_PAGE, title: "EF Harness", description: "Models per role and the API key", keywords: "ef models roles key deepseek" },
      ...ROLE_LABELS.map((row) => ({ id: `ef-role-${row.role}`, title: `EF ${row.label} model`, description: row.hint })),
      { id: "ef-web-lookup", title: "EF web look-up", keywords: "web search planning privacy" },
      { id: "ef-key", title: "EF API key", keywords: "key vault provider" },
    ],
    render: () => (
      <SettingsView ctx={ctx} roles={roles} thinking={thinking} directory={() => current()?.directory} refreshStatus={(directory) => void statuses.refresh(directory)} />
    ),
  });

  // A background project needs the person: a desktop notification whose click opens its EF session.
  rpc(ctx).events.on(
    "needsYou",
    (event) => {
      const notice = readNotice(event.data);
      if (!notice) return;
      const text = notification(notice);
      const ref = notice.sessionID ? ctx.sessions.list().find((session) => session.id === notice.sessionID) : undefined;
      void ctx.attention.notify({
        title: text.title,
        message: text.message,
        id: `ef-${notice.projectId}-${notice.reason}`,
        ...(ref ? { session: { server: ref.server.id, id: ref.id } } : {}),
      });
      void statuses.refresh(event.location.directory);
    },
    { signal: ctx.signal },
  );

  // `/office`, `/board`, … typed in an EF session: the server part asks the window to show that panel.
  rpc(ctx).events.on(
    "openPanel",
    (event) => {
      const request = readOpenPanel(event.data, PANELS);
      if (request) openPanel(request.panel, request.directory ?? event.location.directory, request.sessionID ?? undefined);
    },
    { signal: ctx.signal },
  );

  // The park form's "Switch model" choice: the window opens the EF settings page.
  rpc(ctx).events.on("openSettings", () => openSettings(), { signal: ctx.signal });

  // The All projects panel's Open button: show that project's session, or a new one in its folder.
  if (ctx.desktop) {
    ctx.main(EfEmbeds).on("openProject", (projectId) => {
      void openProject(ctx, projectId);
    });
    ctx.main(EfEmbeds).on("retryBackend", () => {
      const directory = current()?.directory;
      void rpc(ctx)
        .retryDaemon({}, directory ? at(directory) : undefined)
        .catch(() => undefined);
    });
    // A Canvas node or Preview element was pointed at (P1.3). With no folder for its project (not connected), nothing shows.
    ctx.main(EfEmbeds).on("selectTarget", (event) => {
      applySelectEvent(chatTarget, directoryForProject, event);
    });
    ctx.main(EfEmbeds).on("targetGone", (event) => {
      if (event.kind !== "canvas_node" && event.kind !== "preview_element") return;
      chatTarget.gone(event.projectId, event.kind, event.id);
    });
  }

  // While no usable model exists, ask OpenCode again on a timer, so a model connected there clears the gate live.
  const gateTimer = setInterval(() => {
    const directory = current()?.directory;
    const status = directory ? statuses.get(directory) : undefined;
    if (directory && status && status.models.known && status.models.roleModels === 0 && status.models.connections === 0) {
      void hostModels.load(directory);
    }
  }, GATE_POLL_MS);
  ctx.signal.addEventListener("abort", () => clearInterval(gateTimer), { once: true });

  // A project switch drops the chat target held for the folder it leaves (P1.3).
  createEffect(on(() => current()?.directory, (directory) => chatTarget.switchTo(directory), { defer: true }));

  // A session switch is a project switch (plan section 15 C): its EF project becomes harnessd's foreground.
  createEffect(
    on(
      () => {
        const directory = current()?.directory;
        return directory && statuses.get(directory)?.projectId ? directory : undefined;
      },
      (directory) => {
        if (directory) void rpc(ctx).setForeground({ sessionID: current()?.id }, at(directory)).catch(() => undefined);
      },
    ),
  );

  // The embeds' status pill says which step the backend start is on, and why it failed.
  if (ctx.desktop) {
    createEffect(
      on(
        () => {
          const backend = worstBackend(statuses.all().map((value) => value.backend));
          return backend ? JSON.stringify({ state: backend.state, step: backend.step ?? "", reason: backend.reason ?? "" }) : "";
        },
        (report) => {
          if (report) void ctx.main(EfEmbeds).backend(JSON.parse(report) as { state: string; step: string; reason: string }).catch(() => undefined);
        },
      ),
    );
  }

  // The app's colours (R18): open embeds repaint without a reload, on a theme change as well as light and dark.
  if (ctx.desktop) {
    const stopTheme = watchHostTheme(
      () => ctx.appearance.mode(),
      (theme) => void ctx.main(EfEmbeds).theme(theme).catch(() => undefined),
    );
    ctx.signal.addEventListener("abort", stopTheme, { once: true });
  }
}

async function openProject(ctx: Context, projectId: string): Promise<void> {
  const session = ctx.sessions.current();
  const summary = await rpc(ctx)
    .projects({}, session ? at(session.directory) : undefined)
    .catch(() => undefined);
  const rows = summary && typeof summary === "object" ? (summary as { projects?: unknown }).projects : undefined;
  const row = Array.isArray(rows)
    ? (rows as Array<Record<string, unknown>>).find((candidate) => candidate.projectId === projectId)
    : undefined;
  const directory = typeof row?.workspaceDir === "string" ? row.workspaceDir : undefined;
  if (!directory) {
    ctx.toast.show({ title: "That EF project has no folder on this computer", variant: "error" });
    return;
  }
  const existing = ctx.sessions.list().find((ref) => ref.location?.directory === directory);
  if (existing) {
    ctx.tabs.open({ server: existing.server.id, id: existing.id }, { focus: true });
    return;
  }
  const server = session?.server.id;
  if (server) ctx.layout.draft({ server, directory, prompt: "" });
}

export default Plugin.define({ setup, main });

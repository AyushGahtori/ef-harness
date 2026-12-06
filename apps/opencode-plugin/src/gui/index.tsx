/** @jsxImportSource solid-js */
import { Command, ComposerPill, MenuItem, Panel, Plugin, SettingsPage, Slot, usePanel, type Context, type PanelTab } from "@opencode/plugin/gui";
import { createEffect, createSignal, For, on, Show, type JSX } from "solid-js";
import { EfRpc, PANELS, type EfStatus, type PanelId } from "../rpc.js";
import { EfEmbeds } from "./contract.js";
import { main } from "./main.js";
import { notification, PANEL_TITLES, pillView, readNotice, readOpenPanel, readRoles, readStatus, ROLE_LABELS, statusLine } from "./view-model.js";

/**
 * The EF plugin's window part (fusion plan section 7, `src/gui/index.tsx`). Thin on purpose (plan risk table: the GUI
 * API is experimental): every EF surface is the unchanged renderer in an embed, and every action goes through the
 * plugin's server part (`EfRpc`), which acts on the folder's EF project.
 *
 * - Side panels: Office, Board, Canvas, Spec / Plan, Preview, Ship, Diagnostics and All projects.
 * - `session.header` slot: the folder's EF status line.
 * - Composer pill: the model team; it opens the EF settings page.
 * - EF settings page: a model per harnessd role, and the API key hand-off into harnessd's vault.
 * - Needs-you notices become desktop notifications; a session switch makes its EF project harnessd's foreground.
 */

const PANEL_ICONS = {
  office: "workspace",
  board: "checklist",
  canvas: "dot-grid",
  "spec-plan": "file-document",
  preview: "monitor",
  ship: "cloud-upload",
  diagnostics: "speed-test",
  projects: "sessions-stack",
} as const satisfies Record<PanelId, string>;

const SETTINGS_PAGE = "ef-harness";
const KEY_PROVIDERS = ["deepseek", "anthropic", "openai", "openrouter", "gemini"] as const;



function rpc(ctx: Context) {
  // Read the client where it is called: OpenCode gives a new one after its server restarts.
  return ctx.client.rpc(EfRpc);
}

function at(directory: string) {
  return { location: { directory } };
}

/** Each folder's EF status, filled by `status` calls and kept current by the server part's `status` events. */
function createStatusStore(ctx: Context) {
  const [byFolder, setByFolder] = createSignal<Readonly<Record<string, EfStatus>>>({});
  const asked = new Set<string>();
  const put = (directory: string, value: EfStatus | undefined): void => {
    if (value) setByFolder((current) => ({ ...current, [directory]: value }));
  };
  const refresh = async (directory: string): Promise<void> => {
    try {
      put(directory, readStatus(await rpc(ctx).status({}, at(directory))));
    } catch {
      // The server part is starting or the folder has no plugin instance yet; the next event fills it in.
    }
  };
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
    refresh,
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

/** The panel content: the embed that shows this surface of this folder's EF project. */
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
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  });
  return (
    <props.ctx.embeds.View id={embed()} visible={frame.visible()} page={`${props.panel}:${projectId() ?? "-"}`} class="h-full w-full">
      <Show when={error()}>
        <p style={{ padding: "16px" }}>{error()}</p>
      </Show>
    </props.ctx.embeds.View>
  );
}

function HeaderStatus(props: { line: () => string; compact: () => boolean }): JSX.Element {
  return (
    <span data-ef-status title={props.line()} style={{ "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis", opacity: 0.8 }}>
      {props.compact() ? "EF" : props.line()}
    </span>
  );
}

function SettingsView(props: {
  ctx: Context;
  roles: ReturnType<typeof createRoleStore>;
  directory: () => string | undefined;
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
      .catch((cause: unknown) => ctx.toast.show({ title: "EF model not saved", description: String(cause), variant: "error" }))
      .finally(() => setSaving(false));
  };
  const saveKey = (): void => {
    const key = rawKey().trim();
    if (key.length === 0) return;
    const directory = props.directory();
    rpc(ctx)
      .saveKey({ provider: provider(), rawKey: key }, directory ? at(directory) : undefined)
      .then((answer) => {
        const outcome = answer && typeof answer === "object" ? (answer as { outcome?: unknown }).outcome : undefined;
        setKeyOutcome(typeof outcome === "string" ? outcome : "saved");
      })
      .catch((cause: unknown) => setKeyOutcome(`not saved: ${String(cause)}`))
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
          <ctx.ui.Button variant="contrast" onClick={saveKey} disabled={rawKey().trim().length === 0}>
            Save key
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  );
}

export function setup(ctx: Context): void {
  const statuses = createStatusStore(ctx);
  const roles = createRoleStore(ctx);
  const current = () => ctx.sessions.current();
  const panelKey = (panel: PanelId): string => `${ctx.id}:${panel}`;

  const openPanel = (panel: PanelId, directory?: string): boolean => {
    const session = current();
    if (!session || (directory !== undefined && session.directory !== directory)) return false;
    ctx.layout.open(panelKey(panel), session, { tab: "select" });
    return true;
  };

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

  for (const [order, panel] of PANELS.entries()) {
    ctx.add(MenuItem, () => {
      const session = current();
      return {
        menu: "session.panel" as const,
        id: `open-${panel}`,
        title: `EF ${PANEL_TITLES[panel]}`,
        icon: PANEL_ICONS[panel],
        order: 100 + order,
        ...(session && ctx.layout.state(panelKey(panel), session) !== "closed" ? { opened: true } : {}),
        run: () => void openPanel(panel),
      };
    });
    ctx.add(Command, {
      id: `open-${panel}`,
      title: `EF: Open ${PANEL_TITLES[panel]}`,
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

  ctx.add(Slot, {
    at: "session.header",
    render: (input) => <HeaderStatus line={() => statusLine(statuses.get(input.session.directory))} compact={() => input.compact} />,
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
        title: "EF model team",
        run: () => ctx.layout.settings(SETTINGS_PAGE),
      };
    },
  });

  ctx.add(SettingsPage, {
    id: SETTINGS_PAGE,
    title: "EF Harness",
    icon: "models",
    entries: [
      { id: SETTINGS_PAGE, title: "EF Harness", description: "Models per role and the API key", keywords: "ef models roles key deepseek" },
      ...ROLE_LABELS.map((row) => ({ id: `ef-role-${row.role}`, title: `EF ${row.label} model`, description: row.hint })),
      { id: "ef-key", title: "EF API key", keywords: "key vault provider" },
    ],
    render: () => <SettingsView ctx={ctx} roles={roles} directory={() => current()?.directory} />,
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
      if (request) openPanel(request.panel, request.directory ?? event.location.directory);
    },
    { signal: ctx.signal },
  );

  // The All projects panel's Open button: show that project's session, or a new one in its folder.
  if (ctx.desktop) {
    ctx.main(EfEmbeds).on("openProject", (projectId) => {
      void openProject(ctx, projectId);
    });
  }

  // A session switch is a project switch (plan section 15 C): its EF project becomes harnessd's foreground.
  createEffect(
    on(
      () => {
        const directory = current()?.directory;
        return directory && statuses.get(directory)?.projectId ? directory : undefined;
      },
      (directory) => {
        if (directory) void rpc(ctx).setForeground({}, at(directory)).catch(() => undefined);
      },
    ),
  );

  // OpenCode's light or dark mode: open embeds repaint without a reload.
  createEffect(
    on(
      () => ctx.appearance.mode(),
      (mode) => {
        if (ctx.desktop) void ctx.main(EfEmbeds).theme(mode).catch(() => undefined);
      },
      { defer: true },
    ),
  );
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



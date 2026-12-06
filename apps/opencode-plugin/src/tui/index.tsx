import { Plugin } from "@opencode/plugin/tui";
import { createElement, insert } from "@opentui/solid";
import { createSignal } from "solid-js";
import { EfRpc, type EfStatus } from "../rpc.js";
import { notification, readNotice, readRoles, readStatus, ROLE_LABELS, statusLine } from "../gui/view-model.js";

/**
 * The EF plugin's terminal part (fusion plan section 7, `src/tui`): the EF status line under the prompt, needs-you
 * notices, and `/ef-models`, which assigns a model to each harnessd role from OpenCode's model list. Everything goes
 * through the server part (`EfRpc`), so the terminal and the desktop app show the same project.
 *
 * Written without JSX (opentui's Solid element calls), so esbuild builds it like the server part.
 */
type TuiContext = Parameters<Plugin.Definition["setup"]>[0];

export function setup(ctx: TuiContext): () => void {
  const controller = new AbortController();
  const directory = (): string => ctx.location?.directory ?? ctx.data.location.default().directory;
  const rpc = () => ctx.client.rpc(EfRpc);
  const at = () => ({ location: { directory: directory() } });
  const [status, setStatus] = createSignal<EfStatus | undefined>();

  const refresh = async (): Promise<void> => {
    try {
      setStatus(readStatus(await rpc().status({}, at())));
    } catch {
      // The server part is still starting; its first status event fills the line in.
    }
  };
  void refresh();
  rpc().events.on(
    "status",
    (event) => {
      if (event.location.directory === directory()) setStatus(readStatus(event.data));
    },
    { signal: controller.signal },
  );
  rpc().events.on(
    "needsYou",
    (event) => {
      const notice = readNotice(event.data);
      if (!notice) return;
      const text = notification(notice);
      void ctx.attention.notify({ title: text.title, message: text.message, notification: { when: "blurred" }, sound: { name: "question" } });
      ctx.ui.toast.show({ title: text.title, message: text.message, variant: "info" });
      if (event.location.directory === directory()) void refresh();
    },
    { signal: controller.signal },
  );

  const removeSlot = ctx.ui.slot({
    append: "prompt.footer.status",
    render: () => {
      const node = createElement("text");
      insert(node, () => statusLine(status()));
      // opentui's JSX.Element is typed over DOM nodes; its renderer takes the renderable createElement returns.
      return node as never;
    },
  });

  const chooseModels = async (): Promise<void> => {
    let roles: Record<string, string>;
    try {
      roles = readRoles(await rpc().roleModels({}, at()));
    } catch (error) {
      ctx.ui.toast.show({ title: "EF models", message: `The EF backend did not answer: ${String(error)}`, variant: "error" });
      return;
    }
    const role = await ctx.ui.dialog.select({
      title: "EF model per role",
      options: ROLE_LABELS.map((row) => ({ title: row.label, value: row.role, description: roles[row.role] ?? "provider default", footer: row.hint })),
    });
    if (role === undefined) return;
    await ctx.data.location.model.sync().catch(() => undefined);
    const models = ctx.data.location.model.list() ?? [];
    const seen = new Set<string>();
    const options = [{ title: "Provider default", value: "", description: "The connected provider's model for this role" }];
    for (const model of models) {
      if (seen.has(model.modelID)) continue;
      seen.add(model.modelID);
      options.push({ title: model.name, value: model.modelID, description: model.providerID });
    }
    const label = ROLE_LABELS.find((row) => row.role === role)?.label ?? role;
    const model = await ctx.ui.dialog.select({ title: `Model for ${label}`, options, current: roles[role] ?? "" });
    if (model === undefined) return;
    const next = { ...roles };
    if (model.length === 0) delete next[role];
    else next[role] = model;
    try {
      await rpc().setRoleModels({ roles: next }, at());
      ctx.ui.toast.show({ title: "EF models", message: `${label}: ${model.length > 0 ? model : "provider default"}`, variant: "success" });
    } catch (error) {
      ctx.ui.toast.show({ title: "EF models", message: `Not saved: ${String(error)}`, variant: "error" });
    }
  };

  ctx.keymap.layer(() => ({
    commands: [
      {
        id: "ef-models",
        title: "EF: Model per role",
        description: "Choose the model each part of the EF team uses",
        group: "EF Harness",
        palette: true,
        slash: { name: "ef-models" },
        run: () => {
          void chooseModels();
        },
      },
    ],
  }));

  return () => {
    controller.abort();
    removeSlot();
  };
}

export default Plugin.define({ id: "ef-harness", setup });

import type { ReactNode } from "react";
import { renderCenterPanel } from "./center-tabs.js";
import { h, tone } from "./dom.js";
import type { CenterTabId, ShellSlotRegistry, ShellViewModel } from "./types.js";

/**
 * The page an OpenCode side panel shows in embed mode (fusion plan D8): one `CENTER_TABS` slot and nothing else. The
 * left rail (chat), the top bar and the composer are OpenCode's own in the fused app, so they are not drawn here.
 * The panel keeps the same `panel-<tab>` markup the desktop shell uses, so live surfaces (Pixi office, canvas,
 * preview webview) mount exactly as they do there.
 */
export function EmbeddedSurfaceView(props: {
  model: ShellViewModel;
  slots: ShellSlotRegistry;
  tab: CenterTabId;
}): ReactNode {
  const { model, slots, tab } = props;
  const pinned = { ...model, centerTab: tab };
  return h(
    "div",
    {
      id: "single-app-shell",
      "data-embed": "true",
      "data-tab": tab,
      "data-phase": model.phase,
      "data-theme": model.tokens.name,
      "data-revision": String(model.revision),
      "data-connection": model.connection,
      "data-project": model.project.id,
      ...tone(model.tokens.text, model.tokens.canvas),
    },
    h(
      "main",
      {
        "aria-label": model.project.name,
        "data-zone": "center",
        "data-tab": tab,
        "data-worker-count": String(model.workerCount),
      },
      model.connection === "live"
        ? null
        : h("p", { role: "status", "data-connection": model.connection }, "Reconnecting to harnessd…"),
      renderCenterPanel(tab, pinned, slots),
    ),
  );
}

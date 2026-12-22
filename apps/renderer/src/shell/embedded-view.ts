import type { ReactNode } from "react";
import { h } from "./dom.js";
import type { CenterTabId, ShellSlotRegistry, ShellViewModel } from "./types.js";

/**
 * Unified EF Dashboard mount for embedded side panels (OpenCode / desktop webview):
 * renders a single preserved live React root (`ef-unified-dashboard`) containing the
 * animated underline tab bar and all 11 EF surfaces, updated in place with no teardown or flicker.
 */
export function EmbeddedSurfaceView(props: {
  model: ShellViewModel;
  slots: ShellSlotRegistry;
  tab: CenterTabId;
}): ReactNode {
  const { model, tab } = props;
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
      style: {
        width: "100%",
        height: "100vh",
        background: model.tokens.name === "light" ? "#f8fafc" : "#0b0e14",
        color: model.tokens.name === "light" ? "#0f172a" : "#eef2ff",
        overflow: "hidden",
      },
    },
    h(
      "main",
      {
        "aria-label": model.project.name,
        "data-zone": "center",
        "data-tab": tab,
        "data-worker-count": String(model.workerCount),
        style: { width: "100%", height: "100%", padding: 0, margin: 0, overflow: "hidden" },
      },
      h("div", {
        "data-preserve-slot": "ef-unified-dashboard",
        "data-dashboard-tab": tab,
        style: { width: "100%", height: "100%" },
      }),
    ),
  );
}

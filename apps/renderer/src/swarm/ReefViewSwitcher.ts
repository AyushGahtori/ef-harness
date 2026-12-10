import { createElement as h, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactElement } from "react";
import { REEF_VIEW_IDS, REEF_VIEW_LABELS, reefViewForKey, type ReefViewId, type ReefViewStore } from "./reefViews.js";
import "./reefViews.css";

export interface ReefViewSwitcherProps {
  readonly views: ReefViewStore;
  /**
   * What a choice does. The default only selects the view in the store. The shell passes its own: a choice of Office or
   * Board there switches the shell's tab instead, when the panel is not an embedded page.
   */
  readonly choose?: (view: ReefViewId) => void;
}

/**
 * The view switcher above the Reef panel: Reef | Swarm | Office | Board as a WAI-ARIA tablist. Arrow keys move the
 * selection and focus (wrapping), Home and End go to the ends, and only the selected tab is in the tab order (roving
 * tabindex). The selection lives in `ReefViewStore`, so it survives a repaint of the page around it.
 */
export function ReefViewSwitcher(props: ReefViewSwitcherProps): ReactElement {
  const { views } = props;
  const view = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.getView(),
    () => views.getView(),
  );
  // Set when a key moved the selection: the tab that is then selected takes the focus, even after the page repaints
  // (a repaint moves this React root, which drops focus).
  const focusWanted = useRef(false);

  useEffect(() => {
    if (!focusWanted.current) return;
    focusWanted.current = false;
    focusTab(view);
  }, [view]);

  const choose = (next: ReefViewId): void => {
    if (props.choose) props.choose(next);
    else views.select(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = reefViewForKey(view, event.key);
    if (next === null) return;
    event.preventDefault();
    focusWanted.current = true;
    choose(next);
    // A repaint can run after this React update: focus again once the page has settled.
    setTimeout(() => {
      if (!focusWanted.current) return;
      focusWanted.current = false;
      focusTab(views.getView());
    }, 0);
  };

  return h(
    "div",
    {
      className: "reef-switcher",
      role: "tablist",
      "aria-label": "Reef views",
      "data-reef-switcher": "true",
      onKeyDown,
    },
    ...REEF_VIEW_IDS.map((id) => {
      const selected = id === view;
      return h(
        "button",
        {
          key: id,
          type: "button",
          role: "tab",
          id: `reef-tab-${id}`,
          className: "reef-switcher-tab",
          "data-reef-view-tab": id,
          "aria-selected": selected ? "true" : "false",
          tabIndex: selected ? 0 : -1,
          onClick: () => {
            choose(id);
          },
        },
        REEF_VIEW_LABELS[id],
      );
    }),
  );
}

/** Moves the focus to the tab of `view` in the page, when there is a document to focus in. */
function focusTab(view: ReefViewId): void {
  if (typeof document === "undefined") return;
  document.querySelector<HTMLElement>(`[data-reef-view-tab="${view}"]`)?.focus();
}

import { BoardCockpitView, type BoardCockpitBindOptions } from "./board-cockpit-view.js";
import type { DaemonStoreSnapshot } from "./types.js";

/**
 * Seven-lane board HTML for one `DaemonStore.boardView()` snapshot.
 *
 * The shell re-renders every center slot when the daemon store changes, so the tab
 * projects the board from the snapshot it was just handed instead of keeping a
 * second subscription or a cached copy of the task rows between renders.
 */
export function renderBoardSnapshotHtml(
  snapshot: DaemonStoreSnapshot,
  options: BoardCockpitBindOptions,
): string {
  return new BoardCockpitView({
    ...options,
    tasks: snapshot.tasks,
    capacity: snapshot.capacity,
  }).renderHtml();
}

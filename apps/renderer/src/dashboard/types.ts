import type { CenterTabId, DaemonView } from "../shell/types.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { ActivityStore } from "../shell/activity-store.js";
import type { CanvasConnectionStatus, CanvasRpcReply } from "../canvas/CanvasApp.js";
import type { CliRunLogEntry } from "./ConnectionsPanel.js";

export interface DashboardProjectRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly archived?: boolean;
  readonly phase: string | null;
  /** False when nothing is known about the project yet. */
  readonly known: boolean;
  readonly planning: boolean;
  readonly lastBuild: string | null;
  /** Stages with a saved result. */
  readonly done: readonly string[];
  readonly activeWorkers: number;
  readonly building: boolean;
  readonly foreground: boolean;
  readonly needsYou: number;
  readonly needsYouReasons: readonly string[];
  readonly spentMicroUsd: number | null;
  readonly lastActivityMs: number;
  readonly paused: boolean;
  readonly folderMissing?: boolean;
}

export interface DashboardProps {
  readonly activeTab: CenterTabId;
  /** The appearance the host asked for; dark when it has not said. */
  readonly theme?: "light" | "dark";
  readonly view: DaemonView;
  readonly projects: readonly DashboardProjectRow[];
  readonly projectsLoad?: "loading" | "ok" | "failed";
  readonly canvasStatus: CanvasConnectionStatus;
  readonly latestCanvasReply: CanvasRpcReply | null;
  readonly onSelectTab: (tab: CenterTabId) => void;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onDispatchCanvasRpc: (method: string, params: Record<string, unknown>) => void;
  readonly onSendPointToFix: (input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }) => boolean;
  readonly onOpenProject?: (projectId: string) => void;
  readonly onCallConnectionsRpc?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  readonly cliLogsLive?: readonly CliRunLogEntry[];
  readonly activity: ActivityStore;
}

export interface DashboardTabSpec {
  readonly id: CenterTabId;
  readonly label: string;
}

export const DASHBOARD_TABS: readonly DashboardTabSpec[] = [
  { id: "now", label: "Now" },
  { id: "canvas", label: "Canvas" },
  { id: "office", label: "Office" },
  { id: "board", label: "Board" },
  { id: "spec-plan", label: "Spec / Plan" },
  { id: "preview", label: "Preview" },
  { id: "ship", label: "Ship" },
  { id: "diagnostics", label: "Diagnostics" },
  { id: "models", label: "Models & Budget" },
  { id: "projects", label: "All Projects" },
  { id: "xray", label: "X-Ray" },
  { id: "combination", label: "Combination" },
  { id: "swarm", label: "Reef" },
  { id: "connections", label: "Connections" },
];

export type OfficeRoomId =
  | "discovery"
  | "research"
  | "architecture"
  | "planning"
  | "engineering"
  | "qa"
  | "integration"
  | "waiting"
  | "break";


import type { CenterTabId, DaemonView } from "../shell/types.js";
import type { CanvasConnectionStatus, CanvasRpcReply } from "../canvas/CanvasApp.js";
import type { CliRunLogEntry } from "./ConnectionsPanel.js";

export interface DashboardProjectRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly phase: string;
  readonly activeWorkers: number;
  readonly building: boolean;
  readonly foreground: boolean;
  readonly needsYou: number;
  readonly needsYouReasons: readonly string[];
  readonly spentMicroUsd: number;
  readonly lastActivityMs: number;
  readonly paused: boolean;
}

export interface DashboardProps {
  readonly activeTab: CenterTabId;
  readonly view: DaemonView;
  readonly projects: readonly DashboardProjectRow[];
  readonly canvasStatus: CanvasConnectionStatus;
  readonly latestCanvasReply: CanvasRpcReply | null;
  readonly onSelectTab: (tab: CenterTabId) => void;
  readonly onCommand: (command: string) => void;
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
}

export interface DashboardTabSpec {
  readonly id: CenterTabId;
  readonly label: string;
}

export const DASHBOARD_TABS: readonly DashboardTabSpec[] = [
  { id: "canvas", label: "Canvas" },
  { id: "office", label: "Office" },
  { id: "board", label: "Board" },
  { id: "spec-plan", label: "Spec / Plan" },
  { id: "preview", label: "Preview" },
  { id: "ship", label: "Ship" },
  { id: "diagnostics", label: "Diagnostics" },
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

export type AgentRank = "Junior" | "Mid" | "Senior" | "Principal";

export interface ReplayStep {
  readonly index: number;
  readonly timestampMs: number;
  readonly stage: "discovery" | "spec_expansion" | "research" | "architecture" | "planning" | "coding" | "verifying";
  readonly agentId: string;
  readonly agentName: string;
  readonly role: string;
  readonly rank: AgentRank;
  readonly room: OfficeRoomId;
  readonly action: string;
  readonly artifact: string;
  readonly status: "active" | "completed" | "waiting" | "failed";
  readonly model: string;
  readonly mood: "Focused" | "Proud" | "Curious" | "Worried" | "Composed" | "Ready" | "Sleepy";
  readonly elapsedLabel: string;
  readonly handoffFrom?: string;
}

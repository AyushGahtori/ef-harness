import type { RoomId } from "./types.js";

export interface AuditorLaserSweepVisual {
  readonly active: boolean;
  readonly roomId: RoomId;
  readonly progressPct: number;
  readonly currentTarget: string;
  readonly findingsCount: number;
}

export interface Tier0GreenConveyorVisual {
  readonly active: boolean;
  readonly roomId: RoomId;
  readonly lastChunkId: string | null;
  readonly tier0TokensSaved: number;
  readonly llmTokensUsed: number;
}

export interface PrepScoutShuttleVisual {
  readonly active: boolean;
  readonly roomId: RoomId;
  readonly chunkCount: number;
  readonly findingCount: number;
}

export interface WaveProofLampVisual {
  readonly lit: boolean;
  readonly color: "off" | "blue" | "amber" | "green";
  readonly chunkId: string | null;
  readonly detail: string;
}

export interface CloudHandoffSuitcaseVisual {
  readonly ready: boolean;
  readonly roomId: RoomId;
  readonly handoffId: string | null;
  readonly sha256: string | null;
}

export interface OfficeCombinationVisualState {
  readonly runId: string | null;
  readonly auditorLaserSweep: AuditorLaserSweepVisual;
  readonly tier0GreenConveyor: Tier0GreenConveyorVisual;
  readonly prepScoutShuttle: PrepScoutShuttleVisual;
  readonly waveProofLamp: WaveProofLampVisual;
  readonly cloudHandoffSuitcase: CloudHandoffSuitcaseVisual;
  readonly latestLogLine: string | null;
}

export function createInitialOfficeCombinationVisualState(): OfficeCombinationVisualState {
  return {
    runId: null,
    auditorLaserSweep: {
      active: false,
      roomId: "qa-verification-lab",
      progressPct: 0,
      currentTarget: "",
      findingsCount: 0,
    },
    tier0GreenConveyor: {
      active: false,
      roomId: "integration-merge-bay",
      lastChunkId: null,
      tier0TokensSaved: 0,
      llmTokensUsed: 0,
    },
    prepScoutShuttle: {
      active: false,
      roomId: "planning-war-room",
      chunkCount: 0,
      findingCount: 0,
    },
    waveProofLamp: {
      lit: false,
      color: "off",
      chunkId: null,
      detail: "",
    },
    cloudHandoffSuitcase: {
      ready: false,
      roomId: "front-desk",
      handoffId: null,
      sha256: null,
    },
    latestLogLine: null,
  };
}

export function mapCombinationEventToOfficeVisuals(
  prev: OfficeCombinationVisualState,
  event: { readonly type: string; readonly payload?: Record<string, unknown> },
): OfficeCombinationVisualState {
  const payload = event.payload ?? {};
  const runId = typeof payload.runId === "string" ? payload.runId : prev.runId;

  switch (event.type) {
    case "combination.scan.progress": {
      const scanned = typeof payload.scannedCount === "number" ? payload.scannedCount : 0;
      const total = typeof payload.totalCount === "number" && payload.totalCount > 0 ? payload.totalCount : 12;
      return {
        ...prev,
        runId,
        auditorLaserSweep: {
          active: true,
          roomId: "qa-verification-lab",
          progressPct: Math.min(100, Math.round((scanned / total) * 100)),
          currentTarget: typeof payload.currentTarget === "string" ? payload.currentTarget : "",
          findingsCount: typeof payload.findingsCount === "number" ? payload.findingsCount : 0,
        },
      };
    }
    case "combination.chunk.completed": {
      const chunkId = typeof payload.chunkId === "string" ? payload.chunkId : null;
      return {
        ...prev,
        runId,
        tier0GreenConveyor: {
          active: true,
          roomId: "integration-merge-bay",
          lastChunkId: chunkId,
          tier0TokensSaved: typeof payload.tier0TokensSaved === "number" ? payload.tier0TokensSaved : 0,
          llmTokensUsed: typeof payload.llmTokensUsed === "number" ? payload.llmTokensUsed : 0,
        },
        waveProofLamp: {
          lit: true,
          color: "green",
          chunkId,
          detail: typeof payload.title === "string" ? payload.title : "Chunk completed",
        },
      };
    }
    case "combination.scout.ready": {
      return {
        ...prev,
        runId,
        prepScoutShuttle: {
          active: true,
          roomId: "planning-war-room",
          chunkCount: typeof payload.chunkCount === "number" ? payload.chunkCount : 0,
          findingCount: typeof payload.findingCount === "number" ? payload.findingCount : 0,
        },
      };
    }
    case "combination.task.progress": {
      const status = typeof payload.status === "string" ? payload.status : "running";
      const color: WaveProofLampVisual["color"] =
        status === "paused" ? "amber" : status === "completed" || status === "certified" ? "green" : "blue";
      return {
        ...prev,
        runId,
        waveProofLamp: {
          lit: true,
          color,
          chunkId: typeof payload.activeChunkId === "string" ? payload.activeChunkId : null,
          detail: typeof payload.detail === "string" ? payload.detail : status,
        },
      };
    }
    case "combination.log.appended": {
      return {
        ...prev,
        runId,
        latestLogLine: typeof payload.message === "string" ? payload.message : prev.latestLogLine,
      };
    }
    case "combination.handoff.ready": {
      return {
        ...prev,
        runId,
        cloudHandoffSuitcase: {
          ready: true,
          roomId: "front-desk",
          handoffId: typeof payload.handoffId === "string" ? payload.handoffId : null,
          sha256: typeof payload.sha256 === "string" ? payload.sha256 : null,
        },
      };
    }
    default:
      return prev;
  }
}

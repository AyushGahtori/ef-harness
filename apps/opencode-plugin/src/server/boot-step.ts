import fs from "node:fs";
import path from "node:path";
import type { BackendState } from "../rpc.js";

/** The daemon's start-up phases (harnessd-boot.json), in words for the screen (S2 step 5). */
const STEPS: Readonly<Record<string, string>> = {
  loading: "Loading EF…",
  begin: "Starting the backend…",
  acquire_lock: "Starting the backend…",
  open_databases: "Opening databases…",
  reconcile: "Checking the last session…",
  listen: "Almost ready…",
};

/** A boot file older than this is from an earlier start. */
const FRESH_MS = 30_000;

/** The backend state with the step a starting daemon last reported, when there is a recent one. */
export function withBootStep(state: BackendState, profileDir: string, now: number = Date.now()): BackendState {
  if (state.state !== "starting" && state.state !== "retrying") return state;
  try {
    const boot = JSON.parse(fs.readFileSync(path.join(profileDir, "harnessd-boot.json"), "utf8")) as { phase?: unknown; at?: unknown };
    const step = typeof boot.phase === "string" && typeof boot.at === "number" && now - boot.at < FRESH_MS ? STEPS[boot.phase] : undefined;
    return step === undefined ? state : { ...state, step };
  } catch {
    return state;
  }
}

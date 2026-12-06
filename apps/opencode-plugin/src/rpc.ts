import type { Rpc } from "@opencode/plugin/rpc";

/**
 * The typed contract between the EF plugin's server part (inside the OpenCode sidecar, one instance per project
 * folder) and its GUI and TUI parts (plan section 7, `src/rpc.ts`). The GUI calls it with
 * `ctx.client.rpc(EfRpc).<method>(input, { location: { directory } })`, so each call reaches the instance of the
 * session's folder and acts on that folder's EF project.
 *
 * Schemas are JSON Schema so the contract carries no runtime dependency into the GUI bundle; inputs are checked again
 * on the server side (`server/rpc-handlers.ts`) and by harnessd. It is a plain object checked against
 * `Rpc.PortableDefinition` at compile time (what `Rpc.define` returns unchanged), so the server bundle, the GUI bundle
 * and the TUI need no runtime import from `@opencode/plugin/rpc`.
 */
const anything = {} as const;
const object = { type: "object" } as const;

export const PANELS = ["office", "board", "canvas", "spec-plan", "preview", "ship", "diagnostics", "projects"] as const;
export type PanelId = (typeof PANELS)[number];

export const EfRpc = {
  id: "ef-harness",
  methods: {
    /** Connection, this folder's project, live counters: what the header slot and the composer pill show. */
    status: { input: anything, output: anything },
    /** harnessd `snapshot.get` for this folder's project. */
    snapshot: { input: anything, output: anything },
    /** harnessd `projects.summary`: every EF project, for sidebar badges and All projects. */
    projects: { input: anything, output: anything },
    /** Makes this folder's project harnessd's foreground (an OpenCode session switch). */
    setForeground: { input: anything, output: anything },
    /** Asks the GUI to show an EF panel (`/office`, `/board`, …): emits `openPanel`. */
    openPanel: { input: object, output: anything },
    /** harnessd `models.roles.get`. */
    roleModels: { input: anything, output: anything },
    /** harnessd `models.roles.set {roles}`. */
    setRoleModels: { input: object, output: anything },
    /** Phase A key hand-off: harnessd `connections.saveKey` into its vault. The key never comes back out. */
    saveKey: { input: object, output: anything },
    /** The explicit Start build click: `plan.approveStart` then `build.start`. */
    approvePlan: { input: anything, output: anything },
    /** `{ action: "pause" | "stop" | "resume" }` for this folder's build. */
    buildControl: { input: object, output: anything },
  },
  events: {
    /** The folder's status changed (connection, phase, workers, spend). */
    status: { schema: object },
    /** A harnessd event the GUI mirrors (milestones). */
    milestone: { schema: object },
    /** This folder's project needs the person: the GUI raises a desktop notification. */
    needsYou: { schema: object },
    /** Show an EF panel in the session of this folder. */
    openPanel: { schema: object },
  },
} as const satisfies Rpc.PortableDefinition;

export type EfRpcDefinition = typeof EfRpc;

/** What `status` returns and the `status` event carries. */
export interface EfStatus {
  readonly connected: boolean;
  readonly directory: string;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly phase: string | null;
  readonly workers: number;
  readonly needsYou: number;
  readonly spentMicroUsd: number | null;
  readonly building: boolean;
  readonly sequence: number;
}

export interface NeedsYouNotice {
  readonly projectId: string;
  readonly title: string;
  readonly reason: string;
  readonly text: string;
  readonly sessionID: string | null;
}

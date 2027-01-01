import { Ipc } from "@opencode/plugin/gui";
import { Schema } from "effect";

/**
 * The Ipc between the EF plugin's window part and its Electron-main part (fusion plan D8). The window asks main for
 * the embed that shows one EF surface of one project; main creates the WebContentsView, its preload and its harnessd
 * port, and answers with the embed id the window passes to `<ctx.embeds.View>`.
 *
 * Embeds are kept per window, panel and project, so closing a panel tab and opening it again shows the same page
 * with its state (plan Phase 2 exit: "Closing and reopening panels keeps their state").
 */
export const EmbedRequestSchema = Schema.Struct({
  panel: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  theme: Schema.Literals(["light", "dark"]),
});

export const EfEmbeds = Ipc.define({
  id: "ef-harness",
  methods: {
    /** Creates or finds the embed for `{panel, projectId}` in the calling window; returns its id. */
    open: { input: EmbedRequestSchema, output: Schema.String },
    /** Drops the calling window's embed of that panel and project (its page and its harnessd session). */
    release: { input: EmbedRequestSchema },
    /** The app's theme or light/dark mode changed: every embed of the calling window repaints in its colours. */
    theme: { input: Schema.Struct({ mode: Schema.Literals(["light", "dark"]), colors: Schema.Record(Schema.String, Schema.String), still: Schema.Boolean }) },
    /** Where the backend start stands, for the embeds' status pill. Empty `step` and `reason` mean none. */
    backend: { input: Schema.Struct({ state: Schema.String, step: Schema.String, reason: Schema.String }) },
  },
  events: {
    /** The All projects panel asked to open a project (`window.efHost.openProject`). */
    openProject: Schema.String,
    /** An embed's Try again button (`window.efHost.retryBackend`). */
    retryBackend: Schema.String,
    /**
     * A Canvas node or Preview element was pointed at in an embed of this project. `target` is unvalidated here: the
     * window checks it with `parseSelectTarget` (`src/chat-target.ts`), and the main part has already checked it once.
     */
    selectTarget: Schema.Struct({ projectId: Schema.NullOr(Schema.String), target: Schema.Unknown }),
    /** The source of the held target (its Canvas node or Preview element) went away in an embed of this project. */
    targetGone: Schema.Struct({ projectId: Schema.NullOr(Schema.String), kind: Schema.String, id: Schema.String }),
  },
});

import { readFormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import type { ProjectMap } from "./project-map.js";
import { asQuestionForm } from "./question-form.js";

export const FORK_SYNTHETIC_NOTE = "Forked chats don't branch the plan";
export const UNDO_FEATURE_OPTION = "Undo feature";
export const KEEP_FEATURE_OPTION = "Keep feature";
export const MOVE_BLOCKED_OPTION = "Keep session here";

export interface ChatActionsSessionApi {
  switchAgent?(input: { sessionID: string; agent: string }): Promise<unknown>;
  synthetic?(input: { sessionID: string; text: string; description?: string; metadata?: Record<string, unknown>; resume?: boolean }): Promise<unknown>;
  form?: {
    create(input: Record<string, unknown>): Promise<unknown>;
  };
  export?(input: { sessionID: string }): Promise<unknown>;
  import?(input: { data: unknown; directory?: string }): Promise<{ id?: string } | unknown>;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

function deepFind(value: unknown, key: string, depth = 0): unknown {
  if (depth > 5 || !value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (key in record) return record[key];
  for (const child of Object.values(record)) {
    const found = deepFind(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export interface CombinedExportBundle {
  readonly version: 1;
  readonly exportedAt: number;
  readonly sessionID: string;
  readonly opencodeSession: unknown;
  readonly efPortability: unknown;
}

/**
 * EF semantics for host chat actions (Fusion §15.4 F):
 * - fork: switches forked session to Quick Solo Build-agent with synthetic note ("Forked chats don't branch the plan").
 * - revert: offers Form for EF Undo (`undo.execute`).
 * - move: offers Form blocking move for EF sessions.
 * - archive/unarchive: calls `project.archive` / `project.unarchive` closing idle contexts and marking archived in `global.db`.
 * - delete: removes `ef_links` entry while preserving `state.db`.
 * - export/import: combines session export + EF `portability.export`, restoring links cleanly.
 */
export class EfChatActions {
  private readonly openForms = new Map<string, { readonly kind: "revert" | "move"; readonly sessionID: string; readonly featureId?: string }>();

  constructor(
    private readonly client: HarnessdClient,
    private readonly projects: ProjectMap,
    private readonly sessionApi: ChatActionsSessionApi,
    private readonly log: PluginLog,
  ) {}

  async onHostEvent(event: unknown): Promise<void> {
    const body = rec(event);
    const type = typeof body.type === "string" ? body.type : "";
    if (!type) return;

    if (type === "form.replied") {
      await this.handleFormReply(event);
      return;
    }

    const sessionID = String(deepFind(body, "sessionID") ?? deepFind(body, "id") ?? "");
    const parentID = String(deepFind(body, "parentID") ?? deepFind(body, "forkedFrom") ?? "");

    if (type === "session.forked" || (type === "session.created" && parentID.length > 0)) {
      if (parentID && this.projects.hasSession(parentID) && sessionID) {
        await this.handleFork(sessionID);
      }
      return;
    }

    if (!sessionID || !this.projects.hasSession(sessionID)) return;

    if (type === "session.reverted" || type === "message.reverted") {
      const featureId = typeof deepFind(body, "featureId") === "string" ? (deepFind(body, "featureId") as string) : undefined;
      await this.offerRevertForm(sessionID, featureId);
    } else if (type === "session.moved" || type === "session.move") {
      await this.offerMoveBlockedForm(sessionID);
    } else if (type === "session.archived") {
      await this.archiveProject();
      this.projects.removeSession(sessionID);
    } else if (type === "session.unarchived") {
      await this.unarchiveProject();
    } else if (type === "session.deleted") {
      await this.deleteSessionLink(sessionID);
    }
  }

  async handleFork(forkedSessionID: string): Promise<void> {
    this.projects.removeSession(forkedSessionID);
    await this.sessionApi.switchAgent?.({ sessionID: forkedSessionID, agent: "build" }).catch((error: unknown) => {
      this.log("chat_action.fork_switch_failed", { forkedSessionID, error: String(error) });
    });
    await this.sessionApi.synthetic?.({
      sessionID: forkedSessionID,
      text: FORK_SYNTHETIC_NOTE,
      description: "EF Harness fork note",
      metadata: { ef: true, action: "fork" },
      resume: false,
    });
    this.log("chat_action.forked", { forkedSessionID });
  }

  async offerRevertForm(sessionID: string, featureId?: string): Promise<string | undefined> {
    if (!this.sessionApi.form) return undefined;
    const form = rec(
      await this.sessionApi.form.create(asQuestionForm({
        sessionID,
        title: "EF Undo",
        metadata: { kind: "question", ef: "ef.revert", ...(featureId ? { featureId } : {}) },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Revert the EF feature changes too?",
            description: "Reverting chat messages does not automatically undo merged EF feature code.",
            required: true,
            default: KEEP_FEATURE_OPTION,
            custom: false,
            options: [
              { value: UNDO_FEATURE_OPTION, label: UNDO_FEATURE_OPTION, description: "Run EF Undo on the feature" },
              { value: KEEP_FEATURE_OPTION, label: KEEP_FEATURE_OPTION, description: "Keep the EF feature code as-is" },
            ],
          },
        ],
      })),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) {
      this.openForms.set(formID, { kind: "revert", sessionID, ...(featureId ? { featureId } : {}) });
    }
    this.log("chat_action.revert_form", { sessionID, formID });
    return formID;
  }

  async offerMoveBlockedForm(sessionID: string): Promise<string | undefined> {
    if (!this.sessionApi.form) return undefined;
    const form = rec(
      await this.sessionApi.form.create(asQuestionForm({
        sessionID,
        title: "Move blocked for EF session",
        metadata: { kind: "question", ef: "ef.move_blocked" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "EF Harness sessions cannot be moved to another folder.",
            description: "This session is linked to this folder's EF project and state database.",
            required: true,
            default: MOVE_BLOCKED_OPTION,
            custom: false,
            options: [{ value: MOVE_BLOCKED_OPTION, label: MOVE_BLOCKED_OPTION, description: "Keep this session in its project folder" }],
          },
        ],
      })),
    );
    const formID = typeof form.id === "string" ? form.id : undefined;
    if (formID) this.openForms.set(formID, { kind: "move", sessionID });
    this.log("chat_action.move_blocked", { sessionID, formID });
    return formID;
  }

  async archiveProject(): Promise<unknown> {
    const projectId = this.projects.projectId;
    if (!projectId) return { archived: false };
    const result = await this.client.call("project.archive", { projectId });
    this.projects.invalidate();
    this.log("chat_action.archived", { projectId });
    return result;
  }

  async unarchiveProject(): Promise<unknown> {
    const projectId = this.projects.projectId;
    if (!projectId) return { archived: false };
    const result = await this.client.call("project.unarchive", { projectId });
    this.projects.invalidate();
    this.log("chat_action.unarchived", { projectId });
    return result;
  }

  async deleteSessionLink(sessionID: string): Promise<unknown> {
    this.projects.removeSession(sessionID);
    const result = await this.client.call("links.delete", { opencodeSessionId: sessionID });
    this.log("chat_action.deleted_link", { sessionID });
    return result;
  }

  async exportBundle(sessionID: string): Promise<CombinedExportBundle> {
    await this.projects.ensureOpen(sessionID);
    const opencodeSession = this.sessionApi.export ? await this.sessionApi.export({ sessionID }) : null;
    const efPortability = await this.client.call("portability.export", {
      ...(this.projects.projectId ? { projectId: this.projects.projectId } : {}),
    });
    return {
      version: 1,
      exportedAt: Date.now(),
      sessionID,
      opencodeSession,
      efPortability,
    };
  }

  async importBundle(bundle: CombinedExportBundle, workspaceDir: string): Promise<{ readonly sessionID: string | null; readonly efImport: unknown }> {
    let importedSessionID: string | null = null;
    if (bundle.opencodeSession && this.sessionApi.import) {
      const imported = rec(await this.sessionApi.import({ data: bundle.opencodeSession, directory: workspaceDir }));
      if (typeof imported.id === "string") importedSessionID = imported.id;
    }
    const efImport = await this.client.call("portability.import", {
      workspaceDir,
      bundle: bundle.efPortability,
    });
    if (importedSessionID) {
      await this.projects.ensureOpen(importedSessionID);
    }
    return { sessionID: importedSessionID, efImport };
  }

  private async handleFormReply(event: unknown): Promise<void> {
    const reply = readFormReply(event);
    if (!reply) return;
    const { formID } = reply;
    const pending = this.openForms.get(formID);
    if (!pending) return;
    this.openForms.delete(formID);
    if (pending.kind === "revert") {
      const answer = reply.answer;
      if (String(answer.decision ?? "") === UNDO_FEATURE_OPTION) {
        await this.client
          .call("undo.execute", { ...(pending.featureId ? { featureId: pending.featureId } : {}), confirmed: true })
          .catch((error: unknown) => this.log("chat_action.undo_failed", { error: String(error) }));
      }
    }
  }
}

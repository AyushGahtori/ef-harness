import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { l0Scan, repoProfile } from "@ef-harness/brownfield";
import { CasBlobStore, bindKnowledgeGraph, type GlobalBrokerDb } from "@ef-harness/db";
import { DbCasBlobStoreAdapter, createHarnessDocumentConverter } from "@ef-harness/intake";
import type { ArchitectureCanvasNodeInput, CanvasDaemonSession } from "../canvas/session.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { collectL0InWorker } from "./l0-scan-runner.js";

export interface IntakeAttachmentPayload {
  readonly fileName: string;
  readonly mimeType?: string | undefined;
  readonly base64Data: string;
}

export interface BrownfieldOpenSummary {
  readonly scanned: boolean;
  /** How the rest of the pipeline treats this folder. Absent only when no profile could be derived. */
  readonly mode?: repoProfile.RepoMode;
  readonly fileCount: number;
  readonly nodeCount: number;
  readonly frameworks: readonly string[];
}

export interface IngestedAttachmentReceipt {
  readonly fileName: string;
  readonly mimeType: string;
  readonly hash: string;
  readonly bytes: number;
  readonly summary: string;
  /** What the model is given of the file: its text, or why there is none. */
  readonly text: string;
  /** Set for a picture a model can be shown. */
  readonly picture?: { readonly mimeType: string; readonly base64: string };
}

function isNonEmptyRepo(workspaceDir: string): boolean {
  if (!fs.existsSync(workspaceDir)) return false;
  try {
    const entries = fs.readdirSync(workspaceDir);
    return entries.some((name) => name !== ".git" && name !== ".ef-harness");
  } catch {
    return false;
  }
}

/**
 * Runs a read-only `@ef-harness/brownfield` L0 scan when opening a non-empty existing repository
 * that does not yet have an initialized architecture graph, ingesting observed facts and initial
 * architecture nodes into `state.db` and emitting progress events for the UI.
 */
export async function maybeRunBrownfieldOnOpen(
  runtime: ActiveProjectRuntime,
  canvasSession: CanvasDaemonSession,
  emit: (type: string, payload: Record<string, unknown>) => void,
): Promise<BrownfieldOpenSummary | null> {
  if (l0Scan.isTooBroadToScan(runtime.workspaceDir) || !isNonEmptyRepo(runtime.workspaceDir)) return null;
  if (canvasSession.architectureSnapshot().revision !== null) {
    backfillRepoProfile(runtime);
    return null;
  }

  emit("brownfield.scan.started", {
    projectId: runtime.projectId,
    workspaceDir: runtime.workspaceDir,
  });

  // The 'component' node kind comes from state migration v4; nothing mutates the schema here.
  const kgRepo = bindKnowledgeGraph(runtime.stateDb);
  try {
    const graphPort: l0Scan.KnowledgeGraphRepoPort = {
      upsertObservedNode(input) {
        const fields = { ...input.fields, basis: "observed" };
        const existing = kgRepo.getNode(input.id);
        if (!existing) {
          kgRepo.commitChangeSet({
            origin: "research",
            author: "brownfield",
            summary: `observe ${input.id}`,
            nodes: [
              {
                op: "create",
                id: input.id,
                kind: input.kind,
                title: input.title,
                text: input.text,
                status: "active",
                fields,
              },
            ],
          });
          return;
        }
        kgRepo.commitChangeSet({
          origin: "research",
          author: "brownfield",
          summary: `refresh ${input.id}`,
          nodes: [
            {
              op: "update",
              id: input.id,
              class: "clarifying",
              title: input.title,
              text: input.text,
              fields,
            },
          ],
        });
      },
      listObserved() {
        return [];
      },
    };
    const metaPort: l0Scan.StateMetaStore = {
      get: (key) => runtime.stateDb.getMeta(key),
      set: (key, value) => runtime.stateDb.setMeta(key, value),
    };

    const scanner = new l0Scan.BrownfieldL0RepoScanner({
      graph: graphPort,
      meta: metaPort,
    });
    // The walk, stack detection and git reads run on a worker thread; only the cache and fact writes happen here.
    const collected = await collectL0InWorker(runtime.workspaceDir);
    scanner.persistCollected(collected);
    const result = collected.result;

    const nodes: ArchitectureCanvasNodeInput[] = [];
    const packages = result.monorepo.packages.slice(0, 12);
    if (packages.length > 0) {
      packages.forEach((pkg, idx) => {
        nodes.push({
          id: `brownfield-pkg-${String(idx + 1)}`,
          kind: "component",
          title: pkg.name,
          text: `${pkg.path} (${result.stack.frameworks.frameworks.join(", ") || "observed"})`,
          viewLevel: 1,
          x: 80 + (idx % 4) * 240,
          y: 80 + Math.floor(idx / 4) * 140,
          fields: { basis: "observed", brownfieldLayer: "today", path: pkg.path },
        });
      });
    } else {
      const repoLabel = path.basename(runtime.workspaceDir) || runtime.title;
      nodes.push({
        id: "brownfield-root",
        kind: "component",
        title: repoLabel,
        text: `${String(result.files.length)} files (${result.stack.frameworks.frameworks.join(", ") || "observed"})`,
        viewLevel: 1,
        x: 120,
        y: 120,
        fields: { basis: "observed", brownfieldLayer: "today" },
      });
    }

    canvasSession.publishArchitectureRevision({
      revisionId: "brownfield-l0-init",
      projectId: runtime.projectId,
      viewLevel: 1,
      nodes,
      edges: [],
    });

    // One profile for every later stage. Written after the revision so a crash in between re-scans.
    const profile = repoProfile.deriveRepoProfile(result);
    repoProfile.writeRepoProfile(runtime.stateDb, profile);

    emit("brownfield.scan.completed", {
      projectId: runtime.projectId,
      truncated: collected.truncated,
      fileCount: result.files.length,
      nodeCount: nodes.length,
      frameworks: result.stack.frameworks.frameworks,
      durationMs: Math.round(result.durationMs),
      mode: profile.mode,
    });

    return {
      scanned: true,
      mode: profile.mode,
      fileCount: result.files.length,
      nodeCount: nodes.length,
      frameworks: result.stack.frameworks.frameworks,
    };
  } finally {
    kgRepo.close();
  }
}

/**
 * Projects scanned before the repo profile existed have the L0 scan's observed facts but no
 * profile, so every stage would still plan them as greenfield. Derive the profile once from the
 * cached L0 scan. A project the harness built itself has no L0 facts and is left alone: its code
 * is the harness's own output, not code that was already there.
 */
function backfillRepoProfile(runtime: ActiveProjectRuntime): void {
  if (repoProfile.readRepoProfile(runtime.stateDb) !== null) return;
  // The L0 scan persists its stack fact into the knowledge graph; only a scanned project has it.
  const observed = runtime.stateDb.writer.get(
    "SELECT 1 AS present FROM nodes WHERE id = 'brownfield:l0:stack' AND status = 'active' LIMIT 1",
  );
  if (observed === undefined) return;
  const metaPort: l0Scan.StateMetaStore = {
    get: (key) => runtime.stateDb.getMeta(key),
    set: (key, value) => runtime.stateDb.setMeta(key, value),
  };
  const scanner = new l0Scan.BrownfieldL0RepoScanner({
    graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
    meta: metaPort,
  });
  const result = scanner.scan({ repoRoot: runtime.workspaceDir, useCache: true });
  repoProfile.writeRepoProfile(runtime.stateDb, repoProfile.deriveRepoProfile(result));
}

/**
 * Ingests file/image attachments into the CAS blob store via `@ef-harness/intake` so raw bytes
 * are never inlined unbounded into SQLite.
 */
export async function ingestAttachmentsToCas(
  attachments: readonly IntakeAttachmentPayload[] | undefined,
  broker: GlobalBrokerDb | undefined,
  projectId: string,
): Promise<IngestedAttachmentReceipt[]> {
  if (!attachments || attachments.length === 0 || !broker) return [];
  const globalDb = new DatabaseSync(broker.filePath);
  globalDb.exec("PRAGMA busy_timeout = 5000");
  try {
    const cas = new CasBlobStore({
      globalDb,
      rootDir: path.join(broker.layout.root, "cas"),
      sleep: async () => {},
    });
    const adapter = new DbCasBlobStoreAdapter(cas, projectId);
    const { converter } = createHarnessDocumentConverter({
      cas,
      holderId: projectId,
      artifactRoot: path.join(broker.layout.root, "artifacts"),
    });
    const receipts: IngestedAttachmentReceipt[] = [];
    for (const item of attachments) {
      const bytes = new Uint8Array(Buffer.from(item.base64Data, "base64"));
      const mime = item.mimeType ?? "application/octet-stream";
      if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(item.fileName)) {
        const stored = await adapter.putBlob(bytes, { retention: "evidence", holderKind: "project" });
        receipts.push({
          fileName: item.fileName,
          mimeType: mime,
          hash: stored.hash,
          bytes: stored.bytesStored,
          summary: `image ${item.fileName} (${String(stored.bytesStored)} bytes, ${stored.hash})`,
          text: "A picture, sent with the message it was attached to. If you cannot see it and the request depends on it, say so.",
          ...(/^image\/(png|jpe?g|gif|webp)$/i.test(mime) ? { picture: { mimeType: mime.toLowerCase().replace("image/jpg", "image/jpeg"), base64: item.base64Data } } : {}),
        });
      } else if (mime.startsWith("text/") || /\.(txt|md|json|csv|log)$/i.test(item.fileName)) {
        const stored = await adapter.putBlob(bytes, { retention: "evidence", holderKind: "project" });
        receipts.push({
          fileName: item.fileName,
          mimeType: mime,
          hash: stored.hash,
          bytes: stored.bytesStored,
          summary: `${item.fileName} (${String(stored.bytesStored)} bytes, ${stored.hash})`,
          text: Buffer.from(bytes).toString("utf8"),
        });
      } else {
        const stored = await adapter.putBlob(bytes, { retention: "evidence", holderKind: "project" });
        const receipt = { fileName: item.fileName, mimeType: mime, hash: stored.hash, bytes: bytes.byteLength };
        const named = `${item.fileName} (${String(bytes.byteLength)} bytes, ${stored.hash}`;
        try {
          const converted = await converter.convert({ fileName: item.fileName, bytes });
          receipts.push({
            ...receipt,
            summary: `${named}, ${String(converted.normalized.sections.length)} sections)`,
            text: converted.normalized.sections.map((section) => section.text).join("\n"),
          });
        } catch (error) {
          // One unreadable file does not lose the message or the other files.
          const reason = error instanceof Error ? error.message.slice(0, 200) : "unknown reason";
          receipts.push({ ...receipt, summary: `${named}, could not be read)`, text: `This file could not be read (${reason}). Tell the person that.` });
        }
      }
    }
    return receipts;
  } finally {
    globalDb.close();
  }
}

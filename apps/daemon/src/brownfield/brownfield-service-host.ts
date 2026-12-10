import path from "node:path";
import { l0Scan } from "@ef-harness/brownfield";
import { createBaselineTestHealthPort } from "./baseline-test-health.js";
import { BrownfieldService, type BrownfieldEmit, type BrownfieldServiceSummary } from "./brownfield-service.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

/**
 * Keeps one `BrownfieldService` per open project and runs it in the background after the L0 scan,
 * so opening a project never waits for indexing, the debt scan or baseline test health. Progress
 * and failures reach the UI as `brownfield.*` events; nothing here can fail the open.
 */
interface ActivePass {
  readonly controller: AbortController;
  readonly pass: Promise<BrownfieldServiceSummary | null>;
}

export class BrownfieldServiceHost {
  private readonly services = new Map<string, BrownfieldService>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly active = new Map<string, ActivePass>();

  /** Starts a pass for the project and returns at once. A pass already running (and not cancelled) is reused. */
  start(runtime: ActiveProjectRuntime, emit: BrownfieldEmit): void {
    if (l0Scan.isTooBroadToScan(runtime.workspaceDir)) return;
    const existing = this.active.get(runtime.projectId);
    if (existing && !existing.controller.signal.aborted) return;

    const controller = new AbortController();
    const service = this.serviceFor(runtime, emit);
    const pass: Promise<BrownfieldServiceSummary | null> = (async () => {
      if (existing) await existing.pass.catch(() => null);
      if (controller.signal.aborted) {
        emit("brownfield.service.cancelled", { projectId: runtime.projectId });
        return null;
      }
      return service.run({ signal: controller.signal });
    })()
      .catch((error: unknown) => {
        // A cancelled pass can fail outside a step (for example a read that was in flight); that is a cancel, not a failure.
        if (controller.signal.aborted) {
          emit("brownfield.service.cancelled", { projectId: runtime.projectId });
          return null;
        }
        emit("brownfield.service.failed", {
          projectId: runtime.projectId,
          message: error instanceof Error ? error.message : String(error),
        });
        return null;
      })
      .finally(() => {
        this.inFlight.delete(pass);
        if (this.active.get(runtime.projectId)?.pass === pass) {
          this.active.delete(runtime.projectId);
        }
      });

    this.active.set(runtime.projectId, { controller, pass });
    this.inFlight.add(pass);
  }

  /** Cooperatively cancels the in-flight pass for `projectId`. Idempotent: returns false when none is active. */
  cancel(projectId: string): boolean {
    const entry = this.active.get(projectId);
    if (!entry || entry.controller.signal.aborted) return false;
    entry.controller.abort();
    return true;
  }

  /** The running service for a project, if one was started. */
  get(projectId: string): BrownfieldService | undefined {
    return this.services.get(projectId);
  }

  /** Resolves once every running pass has finished, or after `timeoutMs`: shutdown never waits on a long run. */
  async settle(timeoutMs = 5_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([Promise.allSettled([...this.inFlight]), limit]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private serviceFor(runtime: ActiveProjectRuntime, emit: BrownfieldEmit): BrownfieldService {
    const existing = this.services.get(runtime.projectId);
    if (existing) return existing;
    const projectDir = path.dirname(runtime.stateDbPath);
    const scanner = new l0Scan.BrownfieldL0RepoScanner({
      graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
      meta: { get: (key) => runtime.stateDb.getMeta(key), set: (key, value) => runtime.stateDb.setMeta(key, value) },
    });
    const service = new BrownfieldService({
      projectId: runtime.projectId,
      workspaceDir: runtime.workspaceDir,
      stateDb: runtime.stateDb,
      codeIndexPath: path.join(projectDir, "code-index.db"),
      emit,
      testHealth: createBaselineTestHealthPort({
        projectId: runtime.projectId,
        stateDb: runtime.stateDb,
        workspaceDir: runtime.workspaceDir,
        worktreeRoot: path.join(projectDir, "brownfield-worktrees"),
        scanner,
      }),
    });
    this.services.set(runtime.projectId, service);
    return service;
  }
}

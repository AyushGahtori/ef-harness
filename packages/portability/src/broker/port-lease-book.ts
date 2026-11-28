import { PortLeaseCollisionError } from "./errors.js";
import type { PortLeaseBook, PortLeaseRow } from "./types.js";

export class InMemoryPortLeaseBook implements PortLeaseBook {
  private readonly rows = new Map<number, PortLeaseRow>();

  leasePort(
    port: number,
    projectId: string,
    environment: string,
    nowMs: number,
    expiresAtMs: number | null,
  ): PortLeaseRow {
    const existing = this.rows.get(port);
    if (existing && existing.projectId !== projectId) {
      throw new PortLeaseCollisionError(port, existing.projectId);
    }
    const row: PortLeaseRow = {
      port,
      projectId,
      environment,
      leasedAtMs: nowMs,
      expiresAtMs,
    };
    this.rows.set(port, row);
    return row;
  }

  releasePort(port: number, projectId: string): void {
    const existing = this.rows.get(port);
    if (existing?.projectId === projectId) this.rows.delete(port);
  }

  size(): number {
    return this.rows.size;
  }
}

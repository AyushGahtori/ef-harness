import path from "node:path";
import {
  GlobalBrokerDb,
  PortLeaseConflictError as DbPortLeaseConflictError,
  ProjectAlreadyExistsError,
} from "@ef-harness/db";

import { PortLeaseCollisionError } from "./errors.js";
import type { PortLeaseBook, PortLeaseRow } from "./types.js";

export class GlobalPortLeaseAdapter implements PortLeaseBook {
  constructor(private readonly global: GlobalBrokerDb) {}

  leasePort(
    port: number,
    projectId: string,
    environment: string,
    nowMs: number,
    expiresAtMs: number | null,
  ): PortLeaseRow {
    this.ensureProject(projectId);
    const held = this.find(port);
    if (held && held.projectId !== projectId) {
      throw new PortLeaseCollisionError(port, held.projectId);
    }
    if (held) return held;
    try {
      const lease = this.global.leasePort({
        port,
        projectId,
        environment,
        leasedAt: nowMs,
        expiresAt: expiresAtMs,
      });
      return {
        port: lease.port,
        projectId: lease.projectId,
        environment: lease.environment,
        leasedAtMs: lease.leasedAt,
        expiresAtMs: lease.expiresAt,
      };
    } catch (error) {
      if (error instanceof DbPortLeaseConflictError) {
        const owner = this.find(port);
        throw new PortLeaseCollisionError(port, owner?.projectId ?? "unknown");
      }
      throw error;
    }
  }

  releasePort(port: number, projectId: string): void {
    const held = this.find(port);
    if (!held || held.projectId !== projectId) return;
    this.global.releasePort(port);
  }

  size(): number {
    return this.global.listPortLeases().length;
  }

  private find(port: number): PortLeaseRow | undefined {
    const lease = this.global.listPortLeases().find((row) => row.port === port);
    if (!lease) return undefined;
    return {
      port: lease.port,
      projectId: lease.projectId,
      environment: lease.environment,
      leasedAtMs: lease.leasedAt,
      expiresAtMs: lease.expiresAt,
    };
  }

  private ensureProject(projectId: string): void {
    if (this.global.getProject(projectId)) return;
    const root = path.dirname(this.global.filePath);
    try {
      this.global.registerProject({
        id: projectId,
        path: path.join(root, "projects", projectId),
        displayName: projectId,
        schemaVersion: 1,
      });
    } catch (error) {
      if (error instanceof ProjectAlreadyExistsError) return;
      throw error;
    }
  }
}

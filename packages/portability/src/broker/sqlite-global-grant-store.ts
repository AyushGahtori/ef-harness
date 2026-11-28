import path from "node:path";
import {
  BrokerGrantIssuer,
  GlobalBrokerDb,
  ProjectAlreadyExistsError,
  bindBrokerGrantIssuer,
  type GrantMessageSink,
} from "@ef-harness/db";

import type { GlobalDbGrantStore, GrantCurrency, GrantLeaseRow, GrantState } from "./types.js";

const WINDOW_KIND = "monthly";
const WINDOW_END = 8_640_000_000_000_000;

const sink: GrantMessageSink = {
  deliver() {
    return undefined;
  },
};

export class SqliteGlobalGrantStore implements GlobalDbGrantStore {
  private readonly issuer: BrokerGrantIssuer;
  private locked = false;

  constructor(private readonly global: GlobalBrokerDb) {
    this.issuer = bindBrokerGrantIssuer(global, sink);
  }

  get databasePath(): string {
    return this.global.filePath;
  }

  beginImmediate<T>(fn: () => T): T {
    if (this.locked) {
      throw new Error("GlobalDbGrantStore: nested BEGIN IMMEDIATE is not supported.");
    }
    this.locked = true;
    try {
      return fn();
    } finally {
      this.locked = false;
    }
  }

  getPoolRemaining(connectionId: string, currency: GrantCurrency): number {
    const connection = this.global.getConnection(connectionId);
    if (!connection || connection.currency !== currency) return 0;
    const row = asRecord(
      this.global.writer.get(
        `SELECT limit_units, estimated_units
           FROM connection_windows
          WHERE connection = ? AND window_kind = ?`,
        [connectionId, WINDOW_KIND],
      ),
    );
    if (!row) return 0;
    const limit = readInt(row.limit_units);
    const estimated = readInt(row.estimated_units);
    return Math.max(0, limit - estimated);
  }

  setPoolRemaining(connectionId: string, currency: GrantCurrency, units: number): void {
    const connection = this.global.getConnection(connectionId);
    if (!connection || connection.currency !== currency || !Number.isSafeInteger(units) || units < 0) {
      throw new Error("grant pool is not seeded for this connection");
    }
  }

  seedPool(connectionId: string, currency: GrantCurrency, units: number): void {
    const existing = this.global.getConnection(connectionId);
    if (!existing) {
      this.global.upsertConnection({
        id: connectionId,
        provider: "broker",
        route: "api_key",
        currency,
        scale: 1,
        createdAt: 0,
      });
    }
    this.global.transaction(() => {
      this.global.writer.run(
        `INSERT INTO connection_windows(
           connection, window_kind, window_start, window_end, limit_units, estimated_units
         ) VALUES (?, ?, 0, ?, ?, 0)
         ON CONFLICT(connection, window_kind, window_start) DO UPDATE SET
           limit_units = excluded.limit_units`,
        [connectionId, WINDOW_KIND, WINDOW_END, units],
      );
    });
  }

  insertGrant(row: GrantLeaseRow): void {
    this.ensureProject(row.projectId);
    this.issuer.issueGrantNow({
      grantId: row.grantId,
      projectId: row.projectId,
      connectionId: row.connectionId,
      currency: row.currency,
      units: row.grantedAmount,
      concurrency: 1,
      priorityClass: "foreground",
      issuedAt: row.issuedAtMs,
      expiresAt: row.expiresAtMs,
    });
  }

  listOpenGrants(connectionId: string, currency: GrantCurrency): GrantLeaseRow[] {
    return this.global.writer
      .all(
        `SELECT id, project, connection, currency, units, issued_at, expires_at, state, used_units
           FROM grants
          WHERE connection = ? AND currency = ? AND state IN ('issued', 'deposited')`,
        [connectionId, currency],
      )
      .map((row) => readGrant(row));
  }

  updateGrant(row: GrantLeaseRow): void {
    if (row.state === "closed" || row.state === "expired") {
      this.issuer.recordClosure(
        { type: "GrantClosureReport", grantId: row.grantId, usedUnits: row.consumedAmount, unknownUnits: 0 },
        row.expiresAtMs,
      );
      return;
    }
    this.global.writer.run("UPDATE grants SET used_units = ? WHERE id = ?", [row.consumedAmount, row.grantId]);
  }

  reclaimExpired(nowMs: number): number {
    const rows = this.global.writer
      .all(
        `SELECT id, project, connection, currency, units, issued_at, expires_at, state, used_units
           FROM grants
          WHERE expires_at <= ? AND state IN ('issued', 'deposited')`,
        [nowMs],
      )
      .map((row) => readGrant(row));
    let reclaimed = 0;
    for (const row of rows) {
      const recording = this.issuer.recordClosure(
        {
          type: "GrantClosureReport",
          grantId: row.grantId,
          usedUnits: row.consumedAmount,
          unknownUnits: 0,
        },
        nowMs,
      );
      reclaimed += recording.unusedUnitsReturned;
    }
    return reclaimed;
  }

  getGrant(grantId: string): GrantLeaseRow | undefined {
    const row = this.global.writer.get(
      `SELECT id, project, connection, currency, units, issued_at, expires_at, state, used_units
         FROM grants WHERE id = ?`,
      [grantId],
    );
    if (row === undefined || row === null) return undefined;
    return readGrant(row);
  }

  close(): void {
    this.global.close();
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

function readGrant(value: unknown): GrantLeaseRow {
  const row = asRecord(value);
  if (!row) throw new Error("grant row is missing");
  const state = readState(row.state);
  return {
    grantId: readText(row.id),
    projectId: readText(row.project),
    connectionId: readText(row.connection),
    currency: readCurrency(row.currency),
    grantedAmount: readInt(row.units),
    consumedAmount: row.used_units === null || row.used_units === undefined ? 0 : readInt(row.used_units),
    issuedAtMs: readInt(row.issued_at),
    expiresAtMs: readInt(row.expires_at),
    state,
  };
}

function readState(value: unknown): GrantState {
  if (value === "issued" || value === "deposited" || value === "closed" || value === "expired") return value;
  return "issued";
}

function readCurrency(value: unknown): GrantCurrency {
  return value === "ppm" ? "ppm" : "micro_usd";
}

function readText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}

function readInt(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  return value as Record<string, unknown>;
}

import type { EfStatus } from "../rpc.js";
import { readRoles, readStatus } from "./view-model.js";

/**
 * The last live status of one project folder, kept in window storage so the header can paint "Restored from HH:MM"
 * before harnessd answers (P0.3.2). Versioned: a cache written by another plugin version reads as absent. Anything
 * that does not validate (corrupt JSON, wrong folder, future or ancient timestamp) also reads as absent, and the
 * header falls back to "EF · starting backend…" without an error.
 */
export const PAINT_CACHE_VERSION = 1;
/** A cache older than this is not worth restoring: the project has moved on. */
export const PAINT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A cache stamped further ahead of this machine's clock than this is treated as corrupt, not as the future. */
export const PAINT_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface PaintCache {
  readonly version: typeof PAINT_CACHE_VERSION;
  readonly directory: string;
  /** Epoch ms when the status was last seen live. */
  readonly savedAt: number;
  readonly status: EfStatus;
  readonly roles: Readonly<Record<string, string>>;
}

export interface RestoredPaint {
  readonly savedAt: number;
  readonly status: EfStatus;
  readonly roles: Readonly<Record<string, string>>;
}

/** The window-storage key for one folder: a short hash, so any path works as a key. The folder is checked again on read. */
export function paintCacheKey(directory: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < directory.length; index += 1) {
    hash ^= directory.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `paint.${hash.toString(36)}`;
}

/** Builds the cache record for a live status. Only a connected status with a usable answer is worth restoring. */
export function createPaintCache(status: EfStatus, roles: Readonly<Record<string, string>>, savedAt: number): PaintCache | undefined {
  if (!status.connected || status.backend.state !== "ready") return undefined;
  return { version: PAINT_CACHE_VERSION, directory: status.directory, savedAt, status, roles };
}

/** Validates a value read from storage for `directory` at time `now`. Returns undefined for anything it cannot trust. */
export function readPaintCache(value: unknown, directory: string, now: number): RestoredPaint | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.version !== PAINT_CACHE_VERSION) return undefined;
  if (record.directory !== directory) return undefined;
  const savedAt = record.savedAt;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return undefined;
  if (savedAt > now + PAINT_CLOCK_SKEW_MS) return undefined;
  if (now - savedAt > PAINT_CACHE_MAX_AGE_MS) return undefined;
  const status = readStatus(record.status);
  if (!status || status.directory !== directory) return undefined;
  return { savedAt, status, roles: readRoles({ roles: record.roles }) };
}

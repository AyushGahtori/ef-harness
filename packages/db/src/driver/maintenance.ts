import { createNodeSqliteBackend } from "./backend.js";
import { openDatabase } from "./connection.js";

/**
 * Rebuilds a database file in place (`VACUUM`).
 *
 * The driver's default guard denies every `ATTACH` (SQLite's ATTACH is an exfiltration vector),
 * but `VACUUM` internally attaches its rebuild database with an empty filename, so the statement
 * fails with `authorization denied` on a normally-guarded connection. Maintenance code must call
 * this helper instead of running `VACUUM` on a regular writer: it opens a dedicated connection
 * that permits only the empty-filename attach `VACUUM` needs and keeps named ATTACH denied.
 */
export function vacuumDatabase(location: string): void {
  const connection = openDatabase({
    location,
    role: "telemetry",
    access: "writer",
    backend: (options) => createNodeSqliteBackend({ ...options, allowVacuum: true }),
  });
  try {
    connection.exec("VACUUM");
  } finally {
    connection.close();
  }
}

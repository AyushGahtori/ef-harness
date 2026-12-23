import type { ProjectStateDb } from "@ef-harness/db";

/** What the initialise step is told about the stack: the architecture's decisions, not only the project's title. */
export function stackOverviewOf(stateDb: ProjectStateDb, title: string, projectKind: string): string {
  const adrs = stateDb.writer.all(
    `SELECT title, text FROM nodes
      WHERE kind = 'decision' AND status = 'active' AND json_extract(fields, '$.arch_role') = 'adr'
      ORDER BY id`,
    [],
  ) as Array<{ title: string | null; text: string | null }>;
  // The chosen stack itself: without it a React app whose decisions do not say so got a starter with no page.
  const stack = stateDb.writer.all(
    `SELECT title, json_extract(fields, '$.version') AS version FROM nodes
      WHERE kind = 'arch_node' AND status = 'active' AND json_extract(fields, '$.arch_role') = 'stack'
      ORDER BY id`,
    [],
  ) as Array<{ title: string | null; version: string | null }>;
  return [title, projectKind, ...stack.map((item) => `${item.title ?? ""} ${item.version ?? ""}`), ...adrs.map((adr) => `${adr.title ?? ""}: ${adr.text ?? ""}`)].join("\n").trim().slice(0, 8000);
}

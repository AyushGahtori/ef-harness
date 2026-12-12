import type { ProjectStateDb } from "@ef-harness/db";

/** What the initialise step is told about the stack: the architecture's decisions, not only the project's title. */
export function stackOverviewOf(stateDb: ProjectStateDb, title: string, projectKind: string): string {
  const adrs = stateDb.writer.all(
    `SELECT title, text FROM nodes
      WHERE kind = 'decision' AND status = 'active' AND json_extract(fields, '$.arch_role') = 'adr'
      ORDER BY id`,
    [],
  ) as Array<{ title: string | null; text: string | null }>;
  return [title, projectKind, ...adrs.map((adr) => `${adr.title ?? ""}: ${adr.text ?? ""}`)].join("\n").trim().slice(0, 8000);
}

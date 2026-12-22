/**
 * N6: an earlier version emptied an answer when a later step reopened the question. The text, the chosen
 * option and the quotes stayed in the database, so the answer can be put back when the project is opened.
 * Only a decision whose last change is such a reopen is touched.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import type { DiscoveryDbRepo } from "@ef-harness/discovery";

export function restoreErasedAnswers(repo: DiscoveryDbRepo, stateDb: ProjectStateDb): readonly string[] {
  const rows = stateDb.writer.all(
    `SELECT n.id AS id FROM nodes n JOIN change_sets c ON c.id = n.change_set
     WHERE n.kind = 'decision' AND c.summary LIKE 'Reopen % from %'`,
  ) as readonly { id?: unknown }[];
  const restored: string[] = [];
  for (const row of rows) {
    const decision = typeof row.id === "string" ? repo.getDecision(row.id) : null;
    if (!decision) continue;
    const { status, value, evidence } = decision.fields;
    const erased = (status === "open" || status === "conflict") && (value === null || value === undefined);
    if (!erased || decision.text.trim().length === 0 || !Array.isArray(evidence) || evidence.length === 0) continue;
    const change = repo.allocateChangeSet({
      origin: "planner",
      author: "restore",
      summary: `Restore the answer for ${decision.fields.criterion}`,
    });
    repo.updateDecision({
      id: decision.id,
      title: decision.title,
      text: decision.text,
      fields: { ...decision.fields, status: "settled", basis: "explicit", value: decision.text },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: decision.version,
    });
    restored.push(decision.id);
  }
  return restored;
}

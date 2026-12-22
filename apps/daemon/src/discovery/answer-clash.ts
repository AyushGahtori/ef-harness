/** P9: two answers that cannot both be true are said when the second one is given, not at planning time. */
import { plainContradictionConflicts } from "../pipeline/spec-expansion-contradictions.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

const META_ASKED = "answer_clashes_asked";

/**
 * The question to add to the reply when the settled answers now disagree, or null. Each pair of answers is asked about
 * once; changing either answer to another clashing one asks again.
 */
export function newAnswerClash(runtime: Pick<ActiveProjectRuntime, "stateDb" | "discovery">): string | null {
  const decisions = runtime.discovery.repo.listDecisions().map((decision) => ({
    nodeId: decision.id,
    criterionId: decision.fields.criterion,
    title: decision.title,
    text: decision.text,
    status: decision.fields.status,
    value: typeof decision.fields.value === "string" ? decision.fields.value : null,
  }));
  const conflicts = plainContradictionConflicts({ decisions: decisions as never, requirements: [] });
  if (conflicts.length === 0) return null;
  let asked: string[] = [];
  try {
    asked = JSON.parse(runtime.stateDb.getMeta(META_ASKED) ?? "[]") as string[];
  } catch {
    asked = [];
  }
  for (const conflict of conflicts) {
    const answers = conflict.nodeIds.map((id) => decisions.find((item) => item.nodeId === id)).filter((item) => item !== undefined);
    const key = `${conflict.id}|${answers.map((item) => item.value ?? item.text).join("|")}`;
    if (asked.includes(key)) continue;
    runtime.stateDb.setMeta(META_ASKED, JSON.stringify([...asked, key].slice(-20)));
    const shown = answers.map((item, index) => `${String(index + 1)}) ${item.title}: "${item.value ?? item.text}"`).join("  |  ");
    return `Two of your answers disagree. ${shown}. ${conflict.concreteCounterexample} Which is right? ${conflict.resolutionOptions.join(", or ")}.`;
  }
  return null;
}

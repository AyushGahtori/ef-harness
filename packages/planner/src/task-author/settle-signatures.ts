/**
 * One export has one signature. A task that names an export of a task it builds on (an index that hands it on, a second
 * description of the same function) gets the signature of the task that writes it.
 */
import type { AuthorWorld } from "./context-packet.js";
import type { TaskDetail } from "./schema.js";

const PER_FILE = /^(?:GET|POST|PUT|PATCH|DELETE|default)$/;

export function settleSignatures(world: AuthorWorld, details: ReadonlyMap<string, TaskDetail>): Map<string, TaskDetail> {
  const tasks = new Map(world.tasks.map((task) => [task.id, task] as const));
  const buildsOn = (id: string, other: string, seen = new Set<string>()): boolean =>
    (tasks.get(id)?.dependsOn ?? []).some((dep) => dep === other || (!seen.has(dep) && buildsOn(dep, other, seen.add(dep))));
  const written = new Map<string, { task: string; signature: string }[]>();
  const changed = new Map<string, TaskDetail>();
  // What is built first comes first, so a definer is known before the tasks that hand it on.
  const depth = (id: string, seen = new Set<string>()): number =>
    Math.max(0, ...(tasks.get(id)?.dependsOn ?? []).map((dep) => (seen.has(dep) ? 0 : 1 + depth(dep, new Set([...seen, id])))));
  for (const task of [...world.tasks].sort((a, b) => depth(a.id) - depth(b.id))) {
    const detail = details.get(task.id);
    if (detail === undefined) continue;
    let differs = false;
    const exports = detail.exports.map((item) => {
      if (PER_FILE.test(item.name) || !item.signature.includes("(")) return item;
      const definers = written.get(item.name) ?? [];
      const definer = definers.find((other) => buildsOn(task.id, other.task));
      if (definer === undefined) {
        written.set(item.name, [...definers, { task: task.id, signature: item.signature }]);
        return item;
      }
      if (definer.signature === item.signature) return item;
      differs = true;
      return { ...item, signature: definer.signature };
    });
    if (differs) changed.set(task.id, { ...detail, exports });
  }
  return changed;
}

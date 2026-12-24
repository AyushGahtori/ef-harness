/**
 * Leaf-group ids (`LEAFGROUP-NNN`) are planner bookkeeping. Traceability keeps them on the plan.
 * Anything a model reads — the task-author packet and the worker brief — sees the member ids and
 * their own EARS sentences instead.
 */

export interface RequirementGroupMember {
  readonly id: string;
  /** The member's own EARS sentence. */
  readonly text: string;
  readonly entityId?: string | null;
  readonly touches?: readonly string[];
  readonly files?: readonly string[];
  readonly title?: string;
}

/** The rest of the feature, named so a task knows what is built next to it. */
export const alsoInFeatureLine = (titles: readonly string[]): string =>
  `Also in this feature: ${titles.map((title) => title.replace(/[.\s]+$/, "")).join("; ")}.`;

/** The members of this task's groups that did not fit: they are still this task's to build. */
export const alsoCoveredLine = (ids: readonly string[]): string =>
  `Also covered by this task (see kb.get for details): ${ids.join(", ")}.`;
export const MAX_FOCUSED_REQUIREMENTS = 8;
const GROUP_PREFIX = "LEAFGROUP-";

/** One leaf group, with each member's own id and EARS sentence. Passed into the author explicitly. */
export interface RequirementGroupRecord {
  readonly featureId: string;
  readonly groupId: string;
  readonly members: readonly RequirementGroupMember[];
}

/**
 * The leaf groups one planning run minted. Group ids restart at `LEAFGROUP-001` for every project, so each run holds
 * its own registry: nothing is shared between projects in the same daemon.
 */
export class RequirementGroupRegistry {
  private readonly rows = new Map<string, RequirementGroupRecord>();

  remember(featureId: string, groupId: string, members: readonly RequirementGroupMember[]): void {
    const clean = members.filter((member) => !member.id.startsWith(GROUP_PREFIX));
    this.rows.set(`${featureId}\n${groupId}`, { featureId, groupId, members: clean });
  }

  /** A copy of the groups, of one feature when asked, for the caller to pass into a plan or the author. */
  records(featureId?: string): RequirementGroupRecord[] {
    return [...this.rows.values()]
      .filter((row) => featureId === undefined || row.featureId === featureId)
      .map((row) => ({
        featureId: row.featureId,
        groupId: row.groupId,
        members: row.members.map((member) => ({
          id: member.id,
          text: member.text,
          ...(member.entityId !== undefined ? { entityId: member.entityId } : {}),
          ...(member.touches !== undefined ? { touches: [...member.touches] } : {}),
          ...(member.files !== undefined ? { files: [...member.files] } : {}),
          ...(member.title !== undefined ? { title: member.title } : {}),
        })),
      }));
  }
}

/**
 * Copies this feature's groups onto the plan document so a later author run can read them
 * from the saved plan. No groups given: the plan is returned unchanged.
 */
export function stampRequirementGroups<T extends { readonly featureId: string }>(
  plan: T,
  records: readonly RequirementGroupRecord[] = [],
): T {
  const groups = records.filter((group) => group.featureId === plan.featureId);
  if (groups.length === 0) return plan;
  return { ...plan, requirementGroups: groups };
}

/**
 * A group id expands to its member specs, a plain requirement id stays itself, and duplicates are
 * dropped. Same contract as the daemon's `expandRequirementIds`.
 */
export function expandRequirementIds(
  requirementIds: readonly string[],
  memberIdsByGroupId: ReadonlyMap<string, readonly string[]>,
): string[] {
  const expanded: string[] = [];
  const seen = new Set<string>();
  for (const requirementId of requirementIds) {
    for (const memberId of memberIdsByGroupId.get(requirementId) ?? [requirementId]) {
      if (seen.has(memberId)) continue;
      seen.add(memberId);
      expanded.push(memberId);
    }
  }
  return expanded;
}

export function isRequirementGroupId(id: string): boolean {
  return id.startsWith(GROUP_PREFIX);
}

/**
 * Prose with the group ids taken out: a behavior like "Encode 21 decisions for LEAFGROUP-001" is read by a
 * model, which then repeats the id in its own answer and has that answer rejected.
 */
export function withoutGroupIds(text: string): string {
  return text.replace(/\bLEAFGROUP(?:-\d+)?\b/gi, "the feature rules");
}

export interface FocusedTaskFacts {
  readonly featureId?: string;
  readonly requirementIds: readonly string[];
  /** What the task says it delivers: then only that is shown, not its whole group. */
  readonly delivers?: readonly string[];
  readonly entityIds: readonly string[];
  readonly touches: readonly string[];
  readonly exports: readonly string[];
  readonly goal: string;
  readonly files: readonly string[];
}

export interface FocusedRequirements {
  /** Member ids the model may see. Group ids are never included. */
  readonly ids: readonly string[];
  readonly must: readonly { readonly id: string; readonly text: string }[];
  readonly other: string | null;
  readonly grouped: boolean;
}

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "when", "then", "are", "was"]);

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 3 && !STOP_WORDS.has(word)) words.add(word);
  }
  return words;
}

function memberScore(member: RequirementGroupMember, task: FocusedTaskFacts): number {
  const memberWords = wordsOf(`${member.text} ${member.title ?? ""} ${member.id}`);
  let score = 0;
  if (member.entityId != null && member.entityId.length > 0 && task.entityIds.includes(member.entityId)) score += 5;
  for (const tag of member.touches ?? []) {
    if (task.touches.includes(tag)) score += 2;
  }
  for (const name of task.exports) {
    if (name.length > 0 && memberWords.has(name.toLowerCase())) score += 3;
  }
  for (const file of task.files) {
    const baseName = file.split("/").pop() ?? file;
    const stem = baseName.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
    if ((member.files ?? []).some((item) => item === file || item.endsWith(`/${baseName}`))) score += 4;
    if (stem.length >= 3 && memberWords.has(stem)) score += 1;
  }
  for (const word of wordsOf(task.goal)) {
    if (memberWords.has(word)) score += 1;
  }
  return score;
}

/**
 * Expands group ids, ranks members against this task, and shows at most eight, naming the rest.
 * Plain requirement lists (no group id) come back unchanged.
 */
export function focusRequirements(
  task: FocusedTaskFacts,
  memberIdsByGroupId: ReadonlyMap<string, readonly string[]>,
  catalog: ReadonlyMap<string, RequirementGroupMember>,
): FocusedRequirements {
  const grouped = task.requirementIds.some((id) => isRequirementGroupId(id) || memberIdsByGroupId.has(id));
  if (!grouped) {
    return { ids: task.requirementIds, must: [], other: null, grouped: false };
  }
  const group = expandRequirementIds(task.requirementIds, memberIdsByGroupId).filter((id) => !isRequirementGroupId(id));
  const delivered = group.filter((id) => task.delivers?.includes(id) === true);
  // The states a thing moves through hold for every task that touches it: no rule line repeats them.
  const expanded = delivered.length > 0 ? group.filter((id) => delivered.includes(id) || id.startsWith("LIFE-")) : group;
  const beside = group.filter((id) => !expanded.includes(id)).map((id) => catalog.get(id)?.title ?? catalog.get(id)?.text ?? "").filter((title) => title !== "");
  const ranked = expanded.map((id, index) => {
    const member = catalog.get(id) ?? { id, text: "" };
    return { member, index, score: memberScore(member, task) };
  });
  ranked.sort((left, right) => right.score - left.score || left.index - right.index);
  // What a task says it delivers is never cut.
  const limit = delivered.length > 0 ? ranked.length : MAX_FOCUSED_REQUIREMENTS;
  const kept = ranked.slice(0, limit);
  const dropped = ranked.slice(limit).map((row) => row.member.id);
  const must = kept
    .filter((row) => row.member.text.length > 0)
    .map((row) => ({ id: row.member.id, text: row.member.text }));
  const ids = kept.map((row) => row.member.id);
  return {
    ids,
    must,
    other: beside.length > 0 ? alsoInFeatureLine(beside) : dropped.length > 0 ? alsoCoveredLine(dropped) : null,
    grouped: true,
  };
}

export function groupMapFrom(
  explicit: ReadonlyMap<string, readonly string[]> | undefined,
  records: readonly RequirementGroupRecord[] = [],
  featureId?: string,
): ReadonlyMap<string, readonly string[]> {
  if (explicit !== undefined) return explicit;
  const map = new Map<string, readonly string[]>();
  for (const group of records) {
    if (featureId !== undefined && group.featureId !== featureId) continue;
    if (group.members.length > 0) map.set(group.groupId, group.members.map((member) => member.id));
  }
  return map;
}

export function catalogFrom(
  members: readonly RequirementGroupMember[] | undefined,
  records: readonly RequirementGroupRecord[] = [],
  featureId?: string,
  groupIds: readonly string[] = [],
): ReadonlyMap<string, RequirementGroupMember> {
  const catalog = new Map<string, RequirementGroupMember>();
  for (const member of members ?? []) catalog.set(member.id, member);
  for (const group of records) {
    if (!groupIds.includes(group.groupId) || (featureId !== undefined && group.featureId !== featureId)) continue;
    for (const member of group.members) {
      if (!catalog.has(member.id)) catalog.set(member.id, member);
    }
  }
  return catalog;
}

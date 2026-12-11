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

export const OTHER_REQUIREMENTS_LINE = "Other requirements of this feature are owned by other tasks.";
export const MAX_FOCUSED_REQUIREMENTS = 5;
const GROUP_PREFIX = "LEAFGROUP-";

interface GroupRecord {
  readonly featureId: string;
  readonly members: readonly RequirementGroupMember[];
}

/** One leaf group, with each member's own id and EARS sentence. Passed into the author explicitly. */
export interface RequirementGroupRecord {
  readonly featureId: string;
  readonly groupId: string;
  readonly members: readonly RequirementGroupMember[];
}

const groupsById = new Map<string, GroupRecord[]>();

/** Called when a leaf group is minted, so a later packet in this process can expand it. */
export function rememberRequirementGroup(
  featureId: string,
  groupId: string,
  members: readonly RequirementGroupMember[],
): void {
  const clean = members.filter((member) => !member.id.startsWith(GROUP_PREFIX));
  const previous = groupsById.get(groupId) ?? [];
  groupsById.set(groupId, [...previous.filter((row) => row.featureId !== featureId), { featureId, members: clean }]);
}

export function requirementGroupMembers(groupId: string, featureId?: string): readonly RequirementGroupMember[] {
  const rows = groupsById.get(groupId) ?? [];
  if (rows.length === 0) return [];
  if (featureId !== undefined) {
    const match = [...rows].reverse().find((row) => row.featureId === featureId);
    if (match !== undefined) return match.members;
  }
  return rows[rows.length - 1]?.members ?? [];
}

/** Test isolation. Production keeps the map for the life of the process. */
export function clearRequirementGroups(): void {
  groupsById.clear();
}

/** A copy of the groups minted in this process, for the caller to pass into `planAuthorWorld`. */
export function snapshotRequirementGroups(): RequirementGroupRecord[] {
  const records: RequirementGroupRecord[] = [];
  for (const [groupId, rows] of groupsById) {
    for (const row of rows) {
      records.push({
        featureId: row.featureId,
        groupId,
        members: row.members.map((member) => ({
          id: member.id,
          text: member.text,
          ...(member.entityId !== undefined ? { entityId: member.entityId } : {}),
          ...(member.touches !== undefined ? { touches: [...member.touches] } : {}),
          ...(member.files !== undefined ? { files: [...member.files] } : {}),
          ...(member.title !== undefined ? { title: member.title } : {}),
        })),
      });
    }
  }
  return records;
}

/**
 * Copies this feature's groups onto the plan document so a later author run can read them
 * from the saved plan. No groups minted: the plan is returned unchanged.
 */
export function stampRequirementGroups<T extends { readonly featureId: string }>(plan: T): T {
  const groups = snapshotRequirementGroups().filter((group) => group.featureId === plan.featureId);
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

export interface FocusedTaskFacts {
  readonly featureId?: string;
  readonly requirementIds: readonly string[];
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
 * Expands group ids, ranks members against this task, and keeps at most five.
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
  const expanded = expandRequirementIds(task.requirementIds, memberIdsByGroupId).filter((id) => !isRequirementGroupId(id));
  const ranked = expanded.map((id, index) => {
    const member = catalog.get(id) ?? { id, text: "" };
    return { member, index, score: memberScore(member, task) };
  });
  ranked.sort((left, right) => right.score - left.score || left.index - right.index);
  const kept = ranked.slice(0, MAX_FOCUSED_REQUIREMENTS);
  const must = kept
    .filter((row) => row.member.text.length > 0)
    .map((row) => ({ id: row.member.id, text: row.member.text }));
  const ids = kept.map((row) => row.member.id);
  return {
    ids,
    must,
    other: ranked.length > MAX_FOCUSED_REQUIREMENTS ? OTHER_REQUIREMENTS_LINE : null,
    grouped: true,
  };
}

export function groupMapFrom(explicit: ReadonlyMap<string, readonly string[]> | undefined, featureId: string | undefined): ReadonlyMap<string, readonly string[]> {
  if (explicit !== undefined) return explicit;
  const map = new Map<string, readonly string[]>();
  for (const [groupId, rows] of groupsById) {
    const members = requirementGroupMembers(groupId, featureId);
    if (members.length > 0) map.set(groupId, members.map((member) => member.id));
  }
  return map;
}

export function catalogFrom(
  members: readonly RequirementGroupMember[] | undefined,
  featureId: string | undefined,
  groupIds: readonly string[],
): ReadonlyMap<string, RequirementGroupMember> {
  const catalog = new Map<string, RequirementGroupMember>();
  for (const member of members ?? []) catalog.set(member.id, member);
  for (const groupId of groupIds) {
    for (const member of requirementGroupMembers(groupId, featureId)) {
      if (!catalog.has(member.id)) catalog.set(member.id, member);
    }
  }
  return catalog;
}

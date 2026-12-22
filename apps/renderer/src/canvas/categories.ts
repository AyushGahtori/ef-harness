import type { CanonicalGraphNode, CanvasStatusFilter, SemanticZoomLevel } from "./graph/types.js";

export type CanvasCategoryId =
  | "features"
  | "building_blocks"
  | "stored_data"
  | "events"
  | "user_actions"
  | "quality_promises"
  | "unsettled_questions"
  | "pages"
  | "seams"
  | "tools"
  | "more";

export type AccentTone = "purple" | "teal" | "amber" | "blue" | "red" | "green";

export interface CategorySpec {
  readonly id: CanvasCategoryId;
  readonly label: string;
  readonly singular: string;
  readonly chipLabel: string;
  readonly accent: AccentTone;
  readonly pillTone: AccentTone;
  readonly defaultCollapsed?: boolean;
}

export const CATEGORY_SPECS: readonly CategorySpec[] = [
  { id: "features", label: "Features", singular: "Feature", chipLabel: "FEATURE", accent: "purple", pillTone: "purple" },
  { id: "building_blocks", label: "Building Blocks", singular: "Building Block", chipLabel: "BUILDING BLOCK", accent: "teal", pillTone: "teal" },
  { id: "stored_data", label: "Stored Data", singular: "Stored Data", chipLabel: "STORED DATA", accent: "teal", pillTone: "teal" },
  { id: "events", label: "Events", singular: "Event", chipLabel: "EVENT", accent: "purple", pillTone: "purple" },
  { id: "user_actions", label: "User Actions", singular: "User Action", chipLabel: "USER ACTION", accent: "amber", pillTone: "amber" },
  { id: "quality_promises", label: "Quality Promises", singular: "Quality Promise", chipLabel: "QUALITY", accent: "green", pillTone: "green" },
  { id: "unsettled_questions", label: "Unsettled Questions", singular: "Unsettled Question", chipLabel: "DECISION", accent: "amber", pillTone: "amber" },
  { id: "pages", label: "Pages", singular: "Page", chipLabel: "PAGE", accent: "blue", pillTone: "blue" },
  { id: "seams", label: "Seams", singular: "Seam", chipLabel: "SEAM", accent: "purple", pillTone: "purple" },
  { id: "tools", label: "Tools", singular: "Tool", chipLabel: "TOOL", accent: "purple", pillTone: "purple" },
  {
    id: "more",
    label: "More",
    singular: "Architecture",
    chipLabel: "ARCH",
    accent: "blue",
    pillTone: "blue",
    defaultCollapsed: true,
  },
];

const CATEGORY_MAP = new Map<CanvasCategoryId, CategorySpec>(CATEGORY_SPECS.map((s) => [s.id, s]));

export function categorySpec(id: CanvasCategoryId): CategorySpec {
  return CATEGORY_MAP.get(id) ?? CATEGORY_SPECS[CATEGORY_SPECS.length - 1]!;
}

export function nodeArchRole(node: CanonicalGraphNode): string {
  const fields = node.fields;
  if (typeof fields.arch_role === "string" && fields.arch_role.length > 0) return fields.arch_role;
  if (typeof fields.role === "string" && fields.role.length > 0) return fields.role;
  return "";
}

export function isDiagramNode(node: CanonicalGraphNode): boolean {
  const role = nodeArchRole(node);
  if (role === "diagram") return true;
  if (typeof node.fields.mermaid === "string" && node.fields.mermaid.trim().length > 0) return true;
  return node.id.startsWith("diagram:");
}

export function diagramKindOf(node: CanonicalGraphNode): "context" | "data_flow" | "other" {
  const raw = `${node.id} ${String(node.fields.diagram_kind ?? "")} ${node.title}`.toLowerCase();
  if (raw.includes("data_flow") || raw.includes("data flow")) return "data_flow";
  if (raw.includes("context")) return "context";
  return "other";
}

export function classifyNode(node: CanonicalGraphNode): CanvasCategoryId {
  const role = nodeArchRole(node);
  if (role === "feature" || node.kind === "feature") return "features";
  if (role === "module" || node.kind === "brownfield_module") return "building_blocks";
  if (role === "entity" || role === "state_machine" || node.kind === "entity") return "stored_data";
  if (role === "event") return "events";
  if (role === "flow") return "user_actions";
  if (role === "quality_target" || node.kind === "rule") return "quality_promises";
  if (role === "open_question" || node.kind === "decision" || node.kind === "conflict") return "unsettled_questions";
  if (role === "screen" || node.kind === "screen_spec") return "pages";
  if (role === "seam" || node.kind === "seam" || node.kind === "integration" || node.kind === "contract") return "seams";
  if (role === "stack") return "tools";
  // adr, auth, convention, operations, risk, topology, product, app_area, doc_section, or any unknown role
  return "more";
}

export function plainNodeTitle(node: CanonicalGraphNode): string {
  if (isDiagramNode(node)) {
    const kind = diagramKindOf(node);
    if (kind === "context") return "Context Diagram";
    if (kind === "data_flow") return "Data Flow Diagram";
  }
  const raw = (node.title || node.id).trim();
  const stripped = raw
    .replace(/^(?:seam|diagram|arch_node|arch|entity|screen|event|flow|stack|module|contract|decision|question)\s*:\s*/i, "")
    .replace(/\s*\(arch_node\)\s*$/i, "")
    .trim();
  if (stripped.length > 0) return stripped;
  return node.id.replace(/^(?:seam|diagram|arch|F-)/i, "").replace(/[-_:]+/g, " ").trim() || node.id;
}

export function nodeSubtitle(node: CanonicalGraphNode): string {
  if (isDiagramNode(node)) {
    const kind = diagramKindOf(node);
    return kind === "context" ? "System Big Picture" : kind === "data_flow" ? "Interactive Flow Map" : "Diagram";
  }
  const cat = classifyNode(node);
  const role = nodeArchRole(node);
  if (cat === "pages") {
    const route = typeof node.fields.route === "string" ? node.fields.route.trim() : "";
    if (route === "/") return "Home Route";
    if (route.length > 0) return `Route ${route}`;
    return "Page";
  }
  if (role === "state_machine") return "State Machine";
  if (cat === "more" && role.length > 0) {
    return role
      .replace(/_/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return categorySpec(cat).singular;
}

export function isConflictNode(node: CanonicalGraphNode): boolean {
  return node.hasConflict === true || node.kind === "conflict" || node.fields.conflict === true;
}

/** An open question is not a conflict (Section 8). */
export function isOpenDecisionNode(node: CanonicalGraphNode): boolean {
  if (isConflictNode(node)) return false;
  const role = nodeArchRole(node);
  if (role === "open_question") return true;
  if (node.fields.decision_status === "open" || node.fields.open === true) return true;
  if (node.status === "draft") return true;
  if (node.kind === "decision" && (node.basis === "proposed" || node.basis === null)) return true;
  return false;
}

export function isDelegatedNode(node: CanonicalGraphNode): boolean {
  return node.basis === "delegated" || node.basis === "defaulted";
}

export function matchesStatusChip(node: CanonicalGraphNode, filter: CanvasStatusFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "open":
      return isOpenDecisionNode(node);
    case "conflicts":
      return isConflictNode(node);
    case "delegated":
      return isDelegatedNode(node);
    case "working":
      return node.taskBadge === "working" || node.taskBadge === "verifying";
    case "held":
      return node.taskBadge === "held";
    case "done":
      return node.taskBadge === "done";
    default:
      return true;
  }
}

/**
 * Section 7 semantic zoom level visibility:
 * - Level 1: features only
 * - Level 2: adds building blocks
 * - Level 3: adds data, events, pages
 * - Level 4: adds everything
 */
export function nodeVisibleAtCanvasLevel(node: CanonicalGraphNode, level: SemanticZoomLevel): boolean {
  if (isDiagramNode(node)) return true;
  if (level >= 4) return true;
  const cat = classifyNode(node);
  if (level === 1) return cat === "features";
  if (level === 2) return cat === "features" || cat === "building_blocks";
  return (
    cat === "features" ||
    cat === "building_blocks" ||
    cat === "stored_data" ||
    cat === "events" ||
    cat === "pages"
  );
}

export interface OverviewGroupDef {
  readonly id: string;
  readonly title: string;
  readonly accent: AccentTone;
  readonly categories: readonly CanvasCategoryId[];
}

export const OVERVIEW_GROUPS: readonly OverviewGroupDef[] = [
  {
    id: "grp-entry",
    title: "Pages & User Entry",
    accent: "blue",
    categories: ["pages", "user_actions"],
  },
  {
    id: "grp-features",
    title: "Core Application Features",
    accent: "purple",
    categories: ["features"],
  },
  {
    id: "grp-blocks",
    title: "Building Blocks",
    accent: "teal",
    categories: ["building_blocks", "seams"],
  },
  {
    id: "grp-data",
    title: "Stored Data & Events",
    accent: "teal",
    categories: ["stored_data", "events"],
  },
  {
    id: "grp-tools",
    title: "Tools & Deps",
    accent: "purple",
    categories: ["tools", "quality_promises", "unsettled_questions", "more"],
  },
];

export function groupForCategory(cat: CanvasCategoryId): OverviewGroupDef {
  for (const grp of OVERVIEW_GROUPS) {
    if (grp.categories.includes(cat)) return grp;
  }
  return OVERVIEW_GROUPS[OVERVIEW_GROUPS.length - 1]!;
}

export function nodeFileLocation(node: CanonicalGraphNode): { readonly filePath: string; readonly line?: number } | null {
  const raw =
    typeof node.fields.path === "string"
      ? node.fields.path
      : typeof node.fields.filePath === "string"
        ? node.fields.filePath
        : "";
  if (raw.trim().length === 0) return null;
  const line = typeof node.fields.line === "number" && Number.isFinite(node.fields.line) ? node.fields.line : undefined;
  return line !== undefined ? { filePath: raw.trim(), line } : { filePath: raw.trim() };
}

export function formatEdgeLabel(edgeType: string): string {
  const trimmed = edgeType.trim();
  if (!trimmed || trimmed === "relates_to" || trimmed === "edge") return "";
  return trimmed.replace(/_/g, " ");
}

import { fieldOf, globToPrefix, parseTaskMarkdown, type ParsedTask } from "./parse.js";

export const CONTRADICTION_TYPES = [
  "route_not_in_contracts",
  "file_outside_feature_root",
  "duplicate_route_owner",
  "duplicate_export_owner",
  "check_field_not_in_dto",
  "delete_on_append_only",
] as const;
export type ContradictionType = (typeof CONTRADICTION_TYPES)[number];

export interface ContradictionIssue {
  readonly type: ContradictionType;
  readonly taskNumber: number;
  readonly detail: string;
  /** Other task involved, for duplicate-owner issues. */
  readonly otherTask?: number;
}

/** What the architecture says; only the fields a check needs have to be present. */
export interface ArchitectureFacts {
  readonly contracts?: readonly {
    readonly id: string;
    /** For example `POST /api/swipes`. */
    readonly route?: string;
    /** TypeScript text of the DTO; field names are read with a simple `name:` / `name?:` regex. */
    readonly ts?: string;
  }[];
  readonly featureRoots?: Readonly<Record<string, string>>;
  /** Paths any task may write besides its feature root. */
  readonly sharedRoots?: readonly string[];
  /** Entities an ADR or convention says are append-only. */
  readonly appendOnly?: readonly string[];
  /** Maps a task to its feature when the task text does not carry an `F-...` id. */
  readonly featureOfTask?: (task: ParsedTask) => string | undefined;
}

const ROUTE = /\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/[A-Za-z0-9_\-./:{}*]*)/g;
const OWNERSHIP_VERB = /\b(?:implement|implements|add|adds|create|creates|serve|serves|expose|exposes|handle|handles|define|defines|build|builds|own|owns|register|registers)\b/i;
const DESTRUCTIVE_VERB = /\b(?:clear|clears|delete|deletes|remove|removes|truncate|truncates|purge|purges|wipe|wipes|drop|drops)\b/i;
const NEGATION = /\b(?:never|not|no|without|cannot|can't|don't|must not|do not)\b/i;

export function normalizeRoute(method: string, path: string): string {
  const cleaned = path
    .replace(/[?#].*$/, "")
    .replace(/[.,;:]+$/, "")
    .replace(/\/+$/, "")
    .replace(/:[A-Za-z_]\w*|\{[^}]+\}/g, ":p");
  return `${method.toUpperCase()} ${cleaned === "" ? "/" : cleaned}`;
}

function routesIn(text: string): string[] {
  return [...text.matchAll(ROUTE)].map((match) => normalizeRoute(match[1] as string, match[2] as string));
}

function featureOf(task: ParsedTask, architecture: ArchitectureFacts): string | undefined {
  const custom = architecture.featureOfTask?.(task);
  if (custom !== undefined) return custom;
  const idLine = `${fieldOf(task, "task id")} ${task.title}`;
  const roots = Object.keys(architecture.featureRoots ?? {});
  for (const id of roots) if (idLine.includes(id)) return id;
  return /\bF-[A-Za-z0-9]+/.exec(idLine)?.[0];
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.;])\s+|\n/).map((part) => part.trim()).filter((part) => part.length > 0);
}

function entityPattern(entity: string): RegExp {
  const escaped = entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:s|es)?(?:$|[^A-Za-z0-9_])`, "i");
}

export function dtoFields(ts: string): Set<string> {
  return new Set([...ts.matchAll(/(?:^|[{;,\s])([A-Za-z_]\w*)\??\s*:/g)].map((match) => match[1] as string));
}

function planTasks(plan: string | readonly ParsedTask[]): readonly ParsedTask[] {
  return typeof plan === "string" ? parseTaskMarkdown(plan) : plan;
}

export function findContradictions(plan: string | readonly ParsedTask[], architecture: ArchitectureFacts): ContradictionIssue[] {
  const tasks = planTasks(plan);
  const issues: ContradictionIssue[] = [];
  const knownRoutes = new Set((architecture.contracts ?? []).flatMap((contract) => (contract.route === undefined ? [] : routesIn(contract.route))));
  const routeOwners = new Map<string, number[]>();
  const exportOwners = new Map<string, number[]>();

  for (const task of tasks) {
    const textual = [...task.steps, ...task.edgeCases, ...task.verification];

    // route_not_in_contracts
    if (architecture.contracts !== undefined) {
      for (const route of new Set(routesIn(textual.join("\n")))) {
        if (!knownRoutes.has(route)) {
          issues.push({ type: "route_not_in_contracts", taskNumber: task.number, detail: `${route} is not a route of any contract` });
        }
      }
    }

    // file_outside_feature_root
    const feature = featureOf(task, architecture);
    const root = feature === undefined ? undefined : architecture.featureRoots?.[feature];
    if (root !== undefined) {
      const rootPrefix = globToPrefix(root);
      const shared = (architecture.sharedRoots ?? []).map(globToPrefix);
      shared.push(".agent-handoffs");
      for (const entry of task.writeScope) {
        const prefix = globToPrefix(entry);
        const inside = prefix === rootPrefix || prefix.startsWith(`${rootPrefix}/`);
        const allowed = shared.some((s) => prefix === s || prefix.startsWith(`${s}/`));
        if (!inside && !allowed) {
          issues.push({ type: "file_outside_feature_root", taskNumber: task.number, detail: `${entry} is outside ${feature ?? ""} root ${root}` });
        }
      }
    }

    // owner claims
    for (const step of task.steps) {
      if (!OWNERSHIP_VERB.test(step)) continue;
      for (const route of new Set(routesIn(step))) routeOwners.set(route, [...(routeOwners.get(route) ?? []), task.number]);
      for (const match of step.matchAll(/\bexport(?:s|ed)?(?:\s+(?:function|const|class|type|interface))?\s+`([A-Za-z_]\w*)`/gi)) {
        const name = match[1] as string;
        exportOwners.set(name, [...(exportOwners.get(name) ?? []), task.number]);
      }
    }

    // check_field_not_in_dto
    for (const contract of architecture.contracts ?? []) {
      if (contract.ts === undefined) continue;
      const fields = dtoFields(contract.ts);
      if (fields.size === 0) continue;
      const escaped = contract.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      for (const line of task.verification) {
        for (const match of line.matchAll(new RegExp(`\\b${escaped}\\.([A-Za-z_]\\w*)`, "g"))) {
          const field = match[1] as string;
          if (!fields.has(field)) {
            issues.push({ type: "check_field_not_in_dto", taskNumber: task.number, detail: `${contract.id}.${field} is not a field of ${contract.id}` });
          }
        }
        if (new RegExp(`\\b${escaped}\\b`).test(line)) {
          const braces = /\{([^{}]*)\}/.exec(line)?.[1] ?? "";
          for (const key of braces.matchAll(/(?:^|,)\s*"?([A-Za-z_]\w*)"?\s*:/g)) {
            const field = key[1] as string;
            if (!fields.has(field)) {
              issues.push({ type: "check_field_not_in_dto", taskNumber: task.number, detail: `${field} in a ${contract.id} check is not a field of ${contract.id}` });
            }
          }
        }
      }
    }

    // delete_on_append_only
    for (const entity of architecture.appendOnly ?? []) {
      const pattern = entityPattern(entity);
      for (const sentence of sentences(textual.join("\n"))) {
        if (!pattern.test(sentence)) continue;
        const verb = DESTRUCTIVE_VERB.exec(sentence);
        if (verb === null) continue;
        const before = sentence.slice(0, verb.index);
        if (NEGATION.test(before.slice(-40)) || /\bappend-only\b/i.test(before) && NEGATION.test(sentence.slice(0, verb.index + 20))) continue;
        issues.push({ type: "delete_on_append_only", taskNumber: task.number, detail: `"${sentence.slice(0, 80)}" ${verb[0]}s data of append-only ${entity}` });
        break;
      }
    }
  }

  for (const [route, owners] of routeOwners) {
    const unique = [...new Set(owners)];
    for (let i = 1; i < unique.length; i += 1) {
      issues.push({ type: "duplicate_route_owner", taskNumber: unique[i] as number, otherTask: unique[0] as number, detail: `${route} is also implemented by Task ${String(unique[0]).padStart(3, "0")}` });
    }
  }
  for (const [name, owners] of exportOwners) {
    const unique = [...new Set(owners)];
    for (let i = 1; i < unique.length; i += 1) {
      issues.push({ type: "duplicate_export_owner", taskNumber: unique[i] as number, otherTask: unique[0] as number, detail: `export ${name} is also created by Task ${String(unique[0]).padStart(3, "0")}` });
    }
  }
  return issues;
}

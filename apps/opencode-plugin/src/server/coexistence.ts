import path from "node:path";
import type { HarnessdEvent } from "./harnessd/client.js";

export interface ActiveWriteScope {
  readonly taskId: string;
  readonly scope: string;
}

const EDITING_TOOLS = new Set([
  "write",
  "edit",
  "patch",
  "multiedit",
  "apply_patch",
  "delete",
  "rm",
  "str_replace",
  "create_file",
]);

const ACTIVE_TASK_STATUSES = new Set([
  "running",
  "in_progress",
  "leased",
  "building",
  "executing",
  "active",
]);

function normalizeRelPath(filePath: string, rootDir: string): string {
  const resolved = path.isAbsolute(filePath) ? path.relative(rootDir, filePath) : filePath;
  return resolved.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
  let regex = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else if ("+^$.()|[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

export function matchesWriteScope(targetPath: string, scopePattern: string, rootDir: string): boolean {
  const rel = normalizeRelPath(targetPath, rootDir);
  const scope = scopePattern.replaceAll("\\", "/").replace(/^\.\//, "").trim().toLowerCase();
  if (!scope || rel.startsWith("..")) return false;
  if (!scope.includes("*") && !scope.includes("?")) {
    const clean = scope.replace(/\/+$/, "");
    return rel === clean || rel.startsWith(`${clean}/`);
  }
  return globToRegExp(scope).test(rel);
}

function extractTargetPaths(args: Record<string, unknown> | undefined): string[] {
  if (!args) return [];
  const out: string[] = [];
  for (const key of ["filePath", "file_path", "path", "target", "destination"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim().length > 0) out.push(val.trim());
  }
  if (Array.isArray(args.files)) {
    for (const item of args.files) {
      if (typeof item === "string" && item.trim().length > 0) out.push(item.trim());
      else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        for (const key of ["filePath", "file_path", "path"]) {
          if (typeof rec[key] === "string" && (rec[key] as string).trim().length > 0) {
            out.push((rec[key] as string).trim());
          }
        }
      }
    }
  }
  return out;
}

/**
 * Guards Quick Solo Build-agent tool calls against editing files inside active EF worker write scopes
 * received from `board.snapshot` events (Fusion §15.4 / coexistence).
 */
export class CoexistenceGuard {
  private scopes: ActiveWriteScope[] = [];

  constructor(private readonly rootDir: string) {}

  get activeScopes(): readonly ActiveWriteScope[] {
    return this.scopes;
  }

  setActiveScopes(scopes: readonly ActiveWriteScope[]): void {
    this.scopes = [...scopes];
  }

  onDaemonEvent(event: HarnessdEvent): void {
    if (event.type !== "board.snapshot") return;
    const payload = event.payload;
    if (!payload || typeof payload !== "object") return;
    const tasks = Array.isArray((payload as { tasks?: unknown }).tasks)
      ? ((payload as { tasks: unknown[] }).tasks as Record<string, unknown>[])
      : [];
    const next: ActiveWriteScope[] = [];
    for (const task of tasks) {
      if (!task || typeof task !== "object") continue;
      const status = typeof task.status === "string" ? task.status.toLowerCase() : "";
      if (!ACTIVE_TASK_STATUSES.has(status)) continue;
      const taskId = typeof task.id === "string" ? task.id : typeof task.taskId === "string" ? task.taskId : "ef-task";
      const rawScopes = task.writeScope ?? task.write_scope;
      if (Array.isArray(rawScopes)) {
        for (const s of rawScopes) {
          if (typeof s === "string" && s.trim().length > 0) next.push({ taskId, scope: s.trim() });
        }
      } else if (typeof rawScopes === "string" && rawScopes.trim().length > 0) {
        next.push({ taskId, scope: rawScopes.trim() });
      }
    }
    this.scopes = next;
  }

  checkToolExecution(input: {
    readonly sessionID: string;
    readonly tool: string;
    readonly args?: Record<string, unknown>;
    readonly isEfSession: boolean;
  }): void {
    if (input.isEfSession) return;
    if (this.scopes.length === 0) return;
    const toolName = input.tool.trim().toLowerCase();
    if (!EDITING_TOOLS.has(toolName)) return;
    const targets = extractTargetPaths(input.args);
    for (const target of targets) {
      for (const entry of this.scopes) {
        if (matchesWriteScope(target, entry.scope, this.rootDir)) {
          throw new Error(
            `Quick Solo edit blocked: "${target}" is inside active EF write scope "${entry.scope}" (task ${entry.taskId}). Wait for the EF task to finish or /promote this session.`,
          );
        }
      }
    }
  }
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readTaskExportSidecars, type LoadedSidecar, type SidecarDependencyScope } from "@ef-harness/worker-loop";
import { intersectRanges } from "../feature-branches/semver.js";
import { formatLike } from "./manifest-merge.js";

/**
 * Stage 0, reform 3: `KernelSharedFileSynthesizer`. Rebuilds the files that parallel branches
 * would otherwise all edit (package barrels, package.json dependency maps, central registries,
 * runtime asset lists) from `.harness/exports/*.json` sidecars. Pure file work: no model call,
 * and the output depends only on the set of sidecars, never on merge order.
 */
export const BARREL_REGION_START = "// <ef-sidecar-exports> generated from .harness/exports by the kernel; edit the sidecar, not these lines";
export const BARREL_REGION_END = "// </ef-sidecar-exports>";
export const REGISTRY_DIR = ".harness/registries";
export const RUNTIME_ASSETS_FILE = `${REGISTRY_DIR}/runtime-assets.json`;

export type SynthesisConflictKind = "symbol_collision" | "dependency_range" | "registry_key" | "missing_manifest";

export interface SynthesisConflict {
  readonly kind: SynthesisConflictKind;
  readonly path: string;
  readonly detail: string;
  readonly taskIds: readonly string[];
}

export interface SynthesizedFile {
  readonly path: string;
  readonly text: string;
  readonly kind: "barrel" | "manifest" | "registry" | "assets";
}

export interface SynthesisResult {
  readonly ok: boolean;
  readonly sidecarCount: number;
  /** Only files whose text actually changes. */
  readonly files: readonly SynthesizedFile[];
  readonly conflicts: readonly SynthesisConflict[];
  readonly dependenciesChanged: boolean;
}

export function barrelPathFor(packageRoot: string): string {
  return packageRoot === "." ? "src/index.ts" : `${packageRoot}/src/index.ts`;
}

export function manifestPathFor(packageRoot: string): string {
  return packageRoot === "." ? "package.json" : `${packageRoot}/package.json`;
}

/** Plans the synthesized files for `root` from the given sidecars (default: the ones on disk). */
export function synthesizeSharedFiles(root: string, sidecars: readonly LoadedSidecar[] = readTaskExportSidecars(root)): SynthesisResult {
  const conflicts: SynthesisConflict[] = [];
  const files: SynthesizedFile[] = [];
  const byRoot = new Map<string, LoadedSidecar[]>();
  for (const loaded of sidecars) {
    const list = byRoot.get(loaded.sidecar.packageRoot) ?? [];
    list.push(loaded);
    byRoot.set(loaded.sidecar.packageRoot, list);
  }
  let dependenciesChanged = false;
  for (const packageRoot of [...byRoot.keys()].sort()) {
    const group = byRoot.get(packageRoot) ?? [];
    const barrel = synthesizeBarrel(root, packageRoot, group, conflicts);
    if (barrel) files.push(barrel);
    const manifest = synthesizeManifest(root, packageRoot, group, conflicts);
    if (manifest) {
      files.push(manifest);
      dependenciesChanged = true;
    }
  }
  files.push(...synthesizeRegistries(root, sidecars, conflicts));
  const assets = synthesizeAssets(root, sidecars);
  if (assets) files.push(assets);
  return { ok: conflicts.length === 0, sidecarCount: sidecars.length, files, conflicts, dependenciesChanged };
}

/** Writes the planned files. Call only with an `ok` result. */
export function writeSynthesizedFiles(root: string, result: SynthesisResult): string[] {
  if (!result.ok) throw new Error(`sidecar synthesis has ${result.conflicts.length} conflict(s); nothing written`);
  const written: string[] = [];
  for (const file of result.files) {
    const full = path.join(root, ...file.path.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, file.text, "utf8");
    written.push(file.path);
  }
  return written;
}

/** Text of `barrel` with the generated region removed, for lossless-conflict checks. */
export function stripGeneratedRegion(text: string): string {
  const start = text.indexOf(BARREL_REGION_START);
  if (start < 0) return text;
  const endMarker = text.indexOf(BARREL_REGION_END, start);
  if (endMarker < 0) return text;
  let end = endMarker + BARREL_REGION_END.length;
  if (text.startsWith("\r\n", end)) end += 2;
  else if (text.startsWith("\n", end)) end += 1;
  return text.slice(0, start) + text.slice(end);
}

function synthesizeBarrel(
  root: string,
  packageRoot: string,
  group: readonly LoadedSidecar[],
  conflicts: SynthesisConflict[],
): SynthesizedFile | null {
  const barrelPath = barrelPathFor(packageRoot);
  const current = readText(root, barrelPath);
  const handWritten = current === null ? "" : stripGeneratedRegion(current);
  const owners = new Map<string, { fromFile: string; taskId: string }>();
  const values = new Map<string, Set<string>>();
  const types = new Map<string, Set<string>>();
  for (const { sidecar } of group) {
    for (const entry of sidecar.barrelExports) {
      const pairs: [string, Map<string, Set<string>>][] = [
        ...entry.symbols.map((symbol): [string, Map<string, Set<string>>] => [symbol, values]),
        ...(entry.typeOnlySymbols ?? []).map((symbol): [string, Map<string, Set<string>>] => [symbol, types]),
      ];
      for (const [symbol, target] of pairs) {
        const owner = owners.get(symbol);
        if (owner && owner.fromFile !== entry.fromFile) {
          conflicts.push({
            kind: "symbol_collision",
            path: barrelPath,
            detail: `${symbol} is exported from both ${owner.fromFile} and ${entry.fromFile}`,
            taskIds: [owner.taskId, sidecar.taskId].sort(),
          });
          continue;
        }
        owners.set(symbol, { fromFile: entry.fromFile, taskId: sidecar.taskId });
        if (exportedByHand(handWritten, symbol)) continue;
        const set = target.get(entry.fromFile) ?? new Set<string>();
        set.add(symbol);
        target.set(entry.fromFile, set);
      }
    }
  }
  const lines: string[] = [];
  const fromFiles = [...new Set([...values.keys(), ...types.keys()])].sort();
  for (const fromFile of fromFiles) {
    const valueSymbols = [...(values.get(fromFile) ?? [])].sort();
    const typeSymbols = [...(types.get(fromFile) ?? [])].filter((symbol) => !valueSymbols.includes(symbol)).sort();
    if (valueSymbols.length > 0) lines.push(`export { ${valueSymbols.join(", ")} } from ${JSON.stringify(fromFile)};`);
    if (typeSymbols.length > 0) lines.push(`export type { ${typeSymbols.join(", ")} } from ${JSON.stringify(fromFile)};`);
  }
  const eol = current?.includes("\r\n") ? "\r\n" : "\n";
  const region = lines.length === 0 ? "" : [BARREL_REGION_START, ...lines, BARREL_REGION_END].join(eol) + eol;
  const next = placeRegion(current, region, eol);
  if (next === (current ?? "")) return null;
  return { path: barrelPath, text: next, kind: "barrel" };
}

function placeRegion(current: string | null, region: string, eol: string): string {
  if (current === null) return region;
  const start = current.indexOf(BARREL_REGION_START);
  const endMarker = start < 0 ? -1 : current.indexOf(BARREL_REGION_END, start);
  if (start >= 0 && endMarker >= 0) {
    let end = endMarker + BARREL_REGION_END.length;
    if (current.startsWith("\r\n", end)) end += 2;
    else if (current.startsWith("\n", end)) end += 1;
    return current.slice(0, start) + region + current.slice(end);
  }
  if (region.length === 0) return current;
  const separator = current.length === 0 || current.endsWith("\n") ? "" : eol;
  const gap = current.trim().length === 0 ? "" : eol;
  return `${current}${separator}${gap}${region}`;
}

function exportedByHand(text: string, symbol: string): boolean {
  const escaped = symbol.replace(/[$]/g, "\\$");
  const reexport = new RegExp(`export\\s+(?:type\\s+)?\\{[^}]*\\b${escaped}\\b[^}]*\\}`);
  const declared = new RegExp(`export\\s+(?:declare\\s+)?(?:async\\s+)?(?:const|let|var|function\\*?|class|interface|type|enum|abstract\\s+class)\\s+${escaped}\\b`);
  return reexport.test(text) || declared.test(text);
}

function synthesizeManifest(
  root: string,
  packageRoot: string,
  group: readonly LoadedSidecar[],
  conflicts: SynthesisConflict[],
): SynthesizedFile | null {
  const requests = group.flatMap(({ sidecar }) => sidecar.dependencyRequests.map((request) => ({ ...request, taskId: sidecar.taskId })));
  if (requests.length === 0) return null;
  const manifestPath = manifestPathFor(packageRoot);
  const current = readText(root, manifestPath);
  if (current === null) {
    conflicts.push({
      kind: "missing_manifest",
      path: manifestPath,
      detail: `dependency requests target ${manifestPath}, which does not exist`,
      taskIds: [...new Set(requests.map((request) => request.taskId))].sort(),
    });
    return null;
  }
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(current) as Record<string, unknown>;
  } catch {
    conflicts.push({ kind: "missing_manifest", path: manifestPath, detail: "package.json is not valid JSON", taskIds: [] });
    return null;
  }
  const sections: Record<SidecarDependencyScope, Record<string, string>> = {
    dependencies: { ...stringMap(manifest.dependencies) },
    devDependencies: { ...stringMap(manifest.devDependencies) },
  };
  const touched = new Set<SidecarDependencyScope>();
  const byName = new Map<string, typeof requests>();
  for (const request of requests) {
    const list = byName.get(request.name) ?? [];
    list.push(request);
    byName.set(request.name, list);
  }
  for (const name of [...byName.keys()].sort()) {
    const list = byName.get(name) ?? [];
    const scope: SidecarDependencyScope = list.some((item) => item.scope === "dependencies") || name in sections.dependencies ? "dependencies" : "devDependencies";
    let range: string | null = sections[scope][name] ?? sections.devDependencies[name] ?? null;
    for (const item of list) {
      range = range === null ? item.requestedRange : intersectRanges(range, item.requestedRange);
      if (range === null) break;
    }
    if (range === null) {
      const existing = sections[scope][name] ?? sections.devDependencies[name];
      conflicts.push({
        kind: "dependency_range",
        path: manifestPath,
        detail: `${name}: ${[...(existing ? [`${existing} (manifest)`] : []), ...list.map((item) => `${item.requestedRange} (${item.taskId})`)].join(" vs ")} do not intersect`,
        taskIds: [...new Set(list.map((item) => item.taskId))].sort(),
      });
      continue;
    }
    if (scope === "dependencies" && name in sections.devDependencies) {
      delete sections.devDependencies[name];
      touched.add("devDependencies");
    }
    if (sections[scope][name] !== range) {
      sections[scope][name] = range;
      touched.add(scope);
    }
  }
  if (touched.size === 0) return null;
  for (const scope of touched) {
    const sorted = Object.fromEntries(Object.entries(sections[scope]).sort(([left], [right]) => left.localeCompare(right)));
    if (Object.keys(sorted).length === 0 && manifest[scope] === undefined) continue;
    manifest[scope] = sorted;
  }
  const text = formatLike(current, manifest);
  return text === current ? null : { path: manifestPath, text, kind: "manifest" };
}

function synthesizeRegistries(root: string, sidecars: readonly LoadedSidecar[], conflicts: SynthesisConflict[]): SynthesizedFile[] {
  const registries = new Map<string, Map<string, { importFile: string; handlerSymbol: string; taskId: string }>>();
  for (const { sidecar } of sidecars) {
    for (const entry of sidecar.routeOrRpcRegistrations) {
      const registry = registries.get(entry.registryId) ?? new Map();
      const prior = registry.get(entry.key);
      if (prior && (prior.importFile !== entry.importFile || prior.handlerSymbol !== entry.handlerSymbol)) {
        conflicts.push({
          kind: "registry_key",
          path: `${REGISTRY_DIR}/${entry.registryId}.json`,
          detail: `${entry.key} is claimed by ${prior.taskId} (${prior.handlerSymbol}) and ${sidecar.taskId} (${entry.handlerSymbol})`,
          taskIds: [prior.taskId, sidecar.taskId].sort(),
        });
        continue;
      }
      registry.set(entry.key, { importFile: entry.importFile, handlerSymbol: entry.handlerSymbol, taskId: sidecar.taskId });
      registries.set(entry.registryId, registry);
    }
  }
  const files: SynthesizedFile[] = [];
  for (const registryId of [...registries.keys()].sort()) {
    const registry = registries.get(registryId) ?? new Map();
    const entries = [...registry.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => ({ key, importFile: value.importFile, handlerSymbol: value.handlerSymbol, taskId: value.taskId }));
    const filePath = `${REGISTRY_DIR}/${registryId}.json`;
    const text = `${JSON.stringify({ schemaVersion: "ef-registry@1", registryId, entries }, null, 2)}\n`;
    if (readText(root, filePath) !== text) files.push({ path: filePath, text, kind: "registry" });
  }
  return files;
}

function synthesizeAssets(root: string, sidecars: readonly LoadedSidecar[]): SynthesizedFile | null {
  const byRoot = new Map<string, Set<string>>();
  for (const { sidecar } of sidecars) {
    if (sidecar.runtimeAssetGlobs.length === 0) continue;
    const set = byRoot.get(sidecar.packageRoot) ?? new Set<string>();
    for (const glob of sidecar.runtimeAssetGlobs) set.add(glob);
    byRoot.set(sidecar.packageRoot, set);
  }
  if (byRoot.size === 0) return null;
  const packages = Object.fromEntries(
    [...byRoot.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, set]) => [key, [...set].sort()]),
  );
  const text = `${JSON.stringify({ schemaVersion: "ef-runtime-assets@1", packages }, null, 2)}\n`;
  return readText(root, RUNTIME_ASSETS_FILE) === text ? null : { path: RUNTIME_ASSETS_FILE, text, kind: "assets" };
}

function readText(root: string, rel: string): string | null {
  const full = path.join(root, ...rel.split("/"));
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

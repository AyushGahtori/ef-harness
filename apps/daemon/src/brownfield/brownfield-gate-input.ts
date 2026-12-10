import { repoProfile } from "@ef-harness/brownfield";
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import type {
  BaselineDebtPort,
  RegisteredAsset,
  RegisteredName,
} from "@ef-harness/completeness-gate";
import type { ProjectStateDb } from "@ef-harness/db";
import { BROWNFIELD_ASSETS_META_KEY } from "./brownfield-service.js";
import { createBaselineDebtPort } from "./baseline-debt.js";

/** What the gate needs to treat an existing repo as existing: its debt, names and assets. */
export interface BrownfieldGateInput {
  readonly baselineDebt: BaselineDebtPort;
  readonly registry: { readonly names: readonly RegisteredName[] };
  readonly registeredAssets: readonly RegisteredAsset[];
  readonly publicFiles: readonly string[];
  /** File text at the baseline commit, or null when the file did not exist there (or git failed or timed out). */
  readonly textAtBaseline: (relPath: string) => Promise<string | null>;
}

interface GateInputSource {
  readonly stateDb: ProjectStateDb;
  readonly workspaceDir: string;
}

/** Returns null for greenfield, so those audits behave exactly as they did before B2. */
export function brownfieldGateInput(source: GateInputSource): BrownfieldGateInput | null {
  const { stateDb, workspaceDir } = source;
  const profile = repoProfile.readRepoProfile(stateDb);
  if (!repoProfile.isExistingRepo(profile) || profile.baselineCommit === null) return null;
  const baselineCommit = profile.baselineCommit;
  return {
    baselineDebt: createBaselineDebtPort(stateDb),
    registry: { names: readRegisteredNames(stateDb) },
    registeredAssets: readAssets(stateDb),
    publicFiles: readAssets(stateDb).map((asset) => asset.path),
    textAtBaseline: (relPath) => gitShow(workspaceDir, baselineCommit, relPath),
  };
}

/** The fields to spread into a leaf audit. Empty for greenfield. */
export function brownfieldLeafAuditFields(input: BrownfieldGateInput | null): {
  baselineDebt?: BaselineDebtPort;
  registry?: { readonly names: readonly RegisteredName[] };
  registeredAssets?: readonly RegisteredAsset[];
  publicFiles?: readonly string[];
} {
  if (!input) return {};
  return {
    baselineDebt: input.baselineDebt,
    registry: input.registry,
    registeredAssets: input.registeredAssets,
    publicFiles: input.publicFiles,
  };
}

function readRegisteredNames(stateDb: ProjectStateDb): RegisteredName[] {
  const rows = stateDb.writer.all("SELECT kind, value, owner_node, feature FROM names", []) as Array<{
    kind: string;
    value: string;
    owner_node: string;
    feature: string | null;
  }>;
  return rows.map((row) => ({
    kind: row.kind,
    value: row.value,
    feature: row.feature ?? "shared",
    owner: row.feature ?? "shared",
  }));
}

function readAssets(stateDb: ProjectStateDb): RegisteredAsset[] {
  const raw = stateDb.getMeta(BROWNFIELD_ASSETS_META_KEY);
  if (!raw) return [];
  try {
    return (JSON.parse(raw) as Array<{ path: string }>).map((asset) => ({ id: asset.path, path: asset.path }));
  } catch {
    return [];
  }
}

async function gitShow(root: string, commit: string, relPath: string): Promise<string | null> {
  const result = await runCommandAsync("git", ["-C", root, "show", `${commit}:${relPath}`], { maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

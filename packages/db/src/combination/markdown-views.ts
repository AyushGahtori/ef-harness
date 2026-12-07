import fs from "node:fs";
import path from "node:path";
import type {
  AuditChunkRecord,
  CombinationExecutionLogEntry,
  CombinationRunRecord,
  CombinationTaskSpec,
  CombinationWaveRecord,
  InventoryUnit,
  LedgerRow,
  SeamFinding,
} from "@ef-harness/shared-contracts";
import type { CombinationRepository } from "./repository.js";

export const COMBINATION_VIEW_FILES = [
  "ALL_FINDINGS.md",
  "audit_findings.md",
  "audit_progress.md",
  "combination_task.md",
  "integration_progress.md",
  "fixing_run.md",
] as const;

export type CombinationViewFileName = (typeof COMBINATION_VIEW_FILES)[number];

export class AppendOnlyViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppendOnlyViolationError";
  }
}

export function defaultCombinationViewsDir(projectRoot: string): string {
  return path.join(projectRoot, ".harness", "views", "combination");
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ").trim();
}

export function renderAllFindingsMarkdown(
  run: CombinationRunRecord,
  findings: readonly SeamFinding[],
): string {
  const lines: string[] = [
    `# ALL_FINDINGS — ${run.projectId} (${run.id})`,
    "",
    `- **Status:** ${run.status}`,
    `- **Sizing Tier:** ${run.sizingTier}`,
    `- **Total Findings:** ${findings.length}`,
    "",
    "| Code | Status | Severity | Category | Radar | Priority | Units | Required Correction |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const f of findings) {
    lines.push(
      `| ${f.findingCode} | ${f.status} | ${f.severity} | ${f.category} | ${f.radarClass ?? "-"} | ${f.integrationPriority} | ${escapeCell(f.affectedUnits.join(", "))} | ${escapeCell(f.requiredCorrection)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function renderAuditFindingsMarkdown(
  run: CombinationRunRecord,
  findings: readonly SeamFinding[],
): string {
  const lines: string[] = [
    `# Audit Findings — ${run.projectId} (${run.id})`,
    "",
  ];
  for (const f of findings) {
    lines.push(`## ${f.findingCode} — ${f.category} (${f.severity}, ${f.status})`);
    lines.push(`- **Affected Units:** ${f.affectedUnits.join(", ")}`);
    lines.push(
      `- **Files & Symbols:** ${f.filesAndSymbols.map((s) => `${s.path}:${s.lineStart}-${s.lineEnd}#${s.symbol}`).join(", ")}`,
    );
    lines.push(`- **Actual Implementation:** ${f.actualImplementation}`);
    lines.push(`- **Required Architecture:** ${f.requiredArchitecture}`);
    lines.push(`- **Authority Rank Resolved:** ${f.authorityRankResolved ?? "unassigned"}`);
    lines.push(`- **Evidence:** ${f.evidence}`);
    lines.push(`- **Why Defect:** ${f.whyDefect}`);
    lines.push(`- **Required Correction:** ${f.requiredCorrection}`);
    lines.push(`- **Dependencies:** ${f.dependencies.join(", ") || "none"}`);
    lines.push(`- **Verification Rule:** ${f.verificationRule}`);
    lines.push(`- **Integration Priority:** ${f.integrationPriority}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function renderAuditProgressMarkdown(
  run: CombinationRunRecord,
  chunks: readonly AuditChunkRecord[],
  units: readonly InventoryUnit[],
  findings: readonly SeamFinding[],
): string {
  const doneChunks = chunks.filter((c) => c.status === "done").length;
  const openFindings = findings.filter((f) => f.status !== "RESOLVED" && f.status !== "REJECTED").length;
  const lines: string[] = [
    `# Audit Progress — ${run.projectId} (${run.id})`,
    "",
    `- **Status:** ${run.status}`,
    `- **Units:** ${units.length}`,
    `- **Chunks:** ${doneChunks}/${chunks.length} done`,
    `- **Findings:** ${findings.length} total (${openFindings} open)`,
    "",
    "| Chunk | Pass | Domain | Units | Status | Tokens (in/out/cached) |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const c of chunks) {
    lines.push(
      `| ${c.id} | ${c.passNumber} | ${escapeCell(c.domainLabel)} | ${c.unitIds.length} | ${c.status} | ${c.tokensInput}/${c.tokensOutput}/${c.tokensCached} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function renderCombinationTaskMarkdown(
  run: CombinationRunRecord,
  waves: readonly CombinationWaveRecord[],
  tasks: readonly { readonly row: LedgerRow; readonly spec: CombinationTaskSpec }[],
): string {
  const lines: string[] = [
    `# EF Harness Combination Plan — ${run.projectId}`,
    "",
    "## Goal",
    `Combine and certify ${tasks.length} sequential tasks across ${waves.length} waves for run \`${run.id}\`.`,
    "",
    "## Wave plan",
    "| Wave | Label | Milestone | Status | Rationale |",
    "| :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const w of waves) {
    lines.push(
      `| ${w.waveIndex} | ${escapeCell(w.waveLabel)} | ${w.milestoneCode ?? "-"} | ${w.status} | ${escapeCell(w.dependencyRationale)} |`,
    );
  }
  lines.push("", "## Tasks", "");

  for (const { spec } of tasks) {
    lines.push(`### ${spec.id} — ${spec.title}`);
    lines.push("");
    lines.push("#### Architecture.");
    for (const inv of spec.architectureInvariants) lines.push(`- ${inv}`);
    lines.push("");
    lines.push("#### Land.");
    for (const note of spec.landNotes) lines.push(`- ${note}`);
    for (const b of spec.unitBranches) {
      lines.push(
        `- Branch \`${b.branch}\` (\`${b.shortSha}\`, \`${b.mergeAction}\`, patches: ${b.dirtyPatchIds.join(", ") || "none"})`,
      );
    }
    lines.push("");
    lines.push("#### Freeze.");
    for (const contract of spec.freezeContracts) lines.push(`- ${contract}`);
    lines.push("");
    lines.push("#### Seams.");
    if (spec.seamFixes.length === 0) {
      lines.push("- None.");
    } else {
      for (const s of spec.seamFixes) {
        lines.push(
          `- **${s.findingId}**: ${s.summary} (${s.producerSide} -> ${s.consumerSide}) | Edit: ${s.exactEdit} | Proof: ${s.proofAssertion}`,
        );
      }
    }
    lines.push("");
    lines.push("#### Local defects.");
    if (spec.localDefects.length === 0) {
      lines.push("- None.");
    } else {
      for (const d of spec.localDefects) {
        lines.push(`- **${d.findingId}** (${d.location}): ${d.exactEdit}`);
      }
    }
    lines.push("");
    lines.push("#### Shared files.");
    if (spec.sharedFiles.length === 0) {
      lines.push(`- None (lockfilePolicy: ${spec.lockfilePolicy}).`);
    } else {
      for (const sf of spec.sharedFiles) lines.push(`- \`${sf}\``);
    }
    lines.push("");
    lines.push("#### Do not.");
    for (const rule of spec.doNotRules) lines.push(`- ${rule}`);
    lines.push("");
    lines.push("#### Done when.");
    for (const cmd of spec.verificationCommands.innerLoopScoped) lines.push(`- Inner: \`${cmd}\``);
    for (const cmd of spec.verificationCommands.waveOrCommitGate) lines.push(`- Gate: \`${cmd}\``);
    for (const cmd of spec.verificationCommands.schemaAndDiagramChecks) lines.push(`- Schema/Diagram: \`${cmd}\``);
    lines.push(`- Commit: ${spec.commitRule}`);
    for (const cf of spec.contextCarryForward) lines.push(`- Carry-forward: ${cf}`);
    lines.push("");
    lines.push("#### Stop.");
    for (const stop of spec.stopConditions) lines.push(`- ${stop}`);
    lines.push("");
  }

  return lines.join("\n");
}

export function renderIntegrationProgressMarkdown(
  run: CombinationRunRecord,
  ledgerRows: readonly LedgerRow[],
): string {
  const lines: string[] = [
    `# Integration Progress — ${run.projectId} (${run.id})`,
    "",
    `- **Status:** ${run.status}`,
    `- **Integration HEAD:** \`${run.integrationHeadSha}\``,
    `- **Tasks:** ${run.completedTasks}/${run.totalTasks}`,
    "",
    "| Task | Wave | Route | Status | Commit SHA | Findings Resolved | Proof Summary |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const row of ledgerRows) {
    lines.push(
      `| ${row.taskCode} | ${row.waveIndex} | ${row.riskRoute} | ${row.status} | ${row.commitSha ?? "-"} | ${escapeCell(row.findingsResolved.join(", ") || "-")} | ${escapeCell(row.proofSummary ?? "-")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function renderFixingRunEntryMarkdown(entry: CombinationExecutionLogEntry): string {
  const lines: string[] = [
    `## Log #${entry.id} — ${entry.entryKind} (${entry.taskCode ?? entry.waveId ?? "run"})`,
    `- **Timestamp:** ${new Date(entry.createdAt).toISOString()}`,
    `- **Actor:** ${entry.actorRole} (\`${entry.modelId}\`)`,
    `- **Base HEAD:** \`${entry.baseHeadSha}\``,
    `- **New HEAD:** \`${entry.newHeadSha ?? "-"}\``,
    `- **Branches Merged:** ${entry.branchesMerged.join(", ") || "none"}`,
    `- **Patches Applied:** ${entry.patchesApplied.join(", ") || "none"}`,
    `- **Findings Fixed:** ${entry.findingsFixed.join(", ") || "none"}`,
    `- **Files Changed:** ${entry.filesChanged.join(", ") || "none"}`,
    "- **Commands:**",
  ];
  if (entry.commandsRun.length === 0) {
    lines.push("  - none");
  } else {
    for (const cmd of entry.commandsRun) {
      lines.push(`  - \`${cmd.cmd}\` -> exit ${cmd.exitCode} (${cmd.durationMs}ms): ${cmd.summary}`);
    }
  }
  lines.push("", entry.narrativeMarkdown.trim(), "");
  return lines.join("\n");
}

const FIXING_RUN_HEADER = `# Fixing Run Log (Append-Only)\n\n`;

export function appendFixingRunMarkdown(
  viewsDir: string,
  entries: readonly CombinationExecutionLogEntry[],
): string {
  fs.mkdirSync(viewsDir, { recursive: true });
  const filePath = path.join(viewsDir, "fixing_run.md");
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  if (existing.length > 0 && !existing.startsWith("# Fixing Run Log")) {
    throw new AppendOnlyViolationError(
      `refusing to append to ${filePath}: existing file does not match append-only header`,
    );
  }

  let nextContent = existing.length === 0 ? FIXING_RUN_HEADER : existing;
  for (const entry of entries) {
    const marker = `## Log #${entry.id} —`;
    if (nextContent.includes(marker)) {
      continue;
    }
    const block = renderFixingRunEntryMarkdown(entry);
    nextContent = nextContent.endsWith("\n\n")
      ? `${nextContent}${block}\n`
      : nextContent.endsWith("\n")
        ? `${nextContent}\n${block}\n`
        : `${nextContent}\n\n${block}\n`;
  }

  if (existing.length > 0 && !nextContent.startsWith(existing)) {
    throw new AppendOnlyViolationError("append-only invariant violated for fixing_run.md");
  }

  if (nextContent !== existing) {
    fs.writeFileSync(filePath, nextContent, "utf8");
  }
  return filePath;
}

export function materializeCombinationViews(
  repo: CombinationRepository,
  runId: string,
  viewsDir: string,
): Record<CombinationViewFileName, string> {
  const run = repo.getRunById(runId);
  if (!run) {
    throw new Error(`combination_run ${runId} not found`);
  }
  fs.mkdirSync(viewsDir, { recursive: true });

  const units = repo.listInventoryUnits(runId);
  const chunks = repo.listAuditChunks(runId);
  const findings = repo.listFindings(runId);
  const waves = repo.listWaves(runId);
  const tasksWithSpecs = repo.listTasksWithSpecs(runId);
  const ledgerRows = tasksWithSpecs.map((t) => t.row);
  const logEntries = repo.getExecutionLogTail(runId, 0, 10_000);

  const files: Record<CombinationViewFileName, string> = {
    "ALL_FINDINGS.md": path.join(viewsDir, "ALL_FINDINGS.md"),
    "audit_findings.md": path.join(viewsDir, "audit_findings.md"),
    "audit_progress.md": path.join(viewsDir, "audit_progress.md"),
    "combination_task.md": path.join(viewsDir, "combination_task.md"),
    "integration_progress.md": path.join(viewsDir, "integration_progress.md"),
    "fixing_run.md": path.join(viewsDir, "fixing_run.md"),
  };

  fs.writeFileSync(files["ALL_FINDINGS.md"], renderAllFindingsMarkdown(run, findings), "utf8");
  fs.writeFileSync(files["audit_findings.md"], renderAuditFindingsMarkdown(run, findings), "utf8");
  fs.writeFileSync(
    files["audit_progress.md"],
    renderAuditProgressMarkdown(run, chunks, units, findings),
    "utf8",
  );
  fs.writeFileSync(
    files["combination_task.md"],
    renderCombinationTaskMarkdown(run, waves, tasksWithSpecs),
    "utf8",
  );
  fs.writeFileSync(
    files["integration_progress.md"],
    renderIntegrationProgressMarkdown(run, ledgerRows),
    "utf8",
  );
  appendFixingRunMarkdown(viewsDir, logEntries);

  return files;
}

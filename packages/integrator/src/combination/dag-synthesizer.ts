import type {
  AuthorityResolutionResult,
  CombinationPlan,
  CombinationTaskSpec,
  InventoryScanResult,
  InventoryUnit,
  SeamFinding,
  CombinationSizingTier,
} from "./types.js";

export function computeCombinationRiskRoute(task: CombinationTaskSpec): {
  readonly route: "pro" | "std";
  readonly score: number;
  readonly reasons: readonly string[];
} {
  let score = 0;
  const reasons: string[] = [];

  if (task.isMilestoneGate) {
    score += 5;
    reasons.push("milestone_or_release_exit_gate");
  }
  if (task.estimatedTouchesSecurityOrDb) {
    score += 4;
    reasons.push("touches_security_sandbox_auth_or_db_migrations");
  }
  if (task.seamFixes.length >= 3) {
    score += 3;
    reasons.push(`high_seam_density(${task.seamFixes.length})`);
  }
  if (task.unitBranches.length >= 3) {
    score += 2;
    reasons.push(`multi_unit_merge(${task.unitBranches.length})`);
  }
  if (task.unitBranches.some((u) => u.dirtyPatchIds.length > 0)) {
    score += 1;
    reasons.push("contains_uncommitted_worktree_patch_harvest");
  }

  return {
    route: score >= 4 ? "pro" : "std",
    score,
    reasons,
  };
}

export interface DagSynthesizerInput {
  readonly goal: string;
  readonly sourcesRead: readonly string[];
  readonly inventory: InventoryScanResult;
  readonly findings: readonly SeamFinding[];
  readonly resolutions: readonly AuthorityResolutionResult[];
  readonly packageDependencies?: ReadonlyMap<string, readonly string[]>;
  readonly milestoneUnitIds?: ReadonlySet<string>;
  readonly sizingTier?: CombinationSizingTier;
}

function classifyUnitWave(unit: InventoryUnit, isMilestone: boolean): { waveIndex: number; waveLabel: string } {
  if (isMilestone) {
    return { waveIndex: 3, waveLabel: "Wave 3 — Milestone & Release Gates" };
  }
  if (
    unit.changedFiles.some(
      (f) => f.includes("schema/") || f.includes("shared-contracts") || f.endsWith("package.json"),
    )
  ) {
    return { waveIndex: 0, waveLabel: "Wave 0 — Contracts & Baseline" };
  }
  if (
    unit.changedFiles.some(
      (f) => f.includes("packages/db") || f.includes("packages/ipc") || f.includes("packages/git-engine"),
    )
  ) {
    return { waveIndex: 1, waveLabel: "Wave 1 — Storage & Transport" };
  }
  return { waveIndex: 2, waveLabel: "Wave 2 — Domain Engines & Apps" };
}

function padTaskCode(index: number): string {
  return `C${String(index).padStart(2, "0")}`;
}

export function renderTaskMarkdown(task: CombinationTaskSpec, sizingTier: CombinationSizingTier): string {
  const minLines = sizingTier === "L" ? 40 : sizingTier === "M" ? 30 : 20;
  const maxLines = sizingTier === "L" ? 50 : sizingTier === "M" ? 50 : 38;

  const lines: string[] = [];
  lines.push(`### ${task.id} — ${task.title}`);
  lines.push("");
  lines.push("Architecture.");
  for (const inv of task.architectureInvariants) {
    lines.push(`- ${inv}`);
  }
  lines.push("");
  lines.push("Land.");
  for (const u of task.unitBranches) {
    const patchNote =
      u.dirtyPatchIds.length > 0 ? ` | patches: ${u.dirtyPatchIds.join(", ")}` : "";
    lines.push(
      `- Task ${u.taskNum} (\`${u.branch}\` @ \`${u.shortSha}\`): ${u.mergeAction}${patchNote}`,
    );
  }
  for (const ln of task.landNotes) {
    lines.push(`- ${ln}`);
  }
  lines.push("");
  lines.push("Freeze.");
  for (const fc of task.freezeContracts) {
    lines.push(`- ${fc}`);
  }
  lines.push("");
  lines.push("Seams.");
  if (task.seamFixes.length === 0) {
    lines.push("- None (zero cross-unit seams assigned).");
  } else {
    task.seamFixes.forEach((s, idx) => {
      lines.push(
        `${idx + 1}. [${s.findingId}] ${s.summary} | Producer: ${s.producerSide} | Consumer: ${s.consumerSide} | Edit: ${s.exactEdit} | Proof: ${s.proofAssertion}`,
      );
    });
  }
  lines.push("");
  lines.push("Local defects.");
  if (task.localDefects.length === 0) {
    lines.push("- None.");
  } else {
    for (const ld of task.localDefects) {
      lines.push(`- [${ld.findingId}] ${ld.location}: ${ld.exactEdit}`);
    }
  }
  lines.push("");
  lines.push("Shared files.");
  if (task.sharedFiles.length === 0) {
    lines.push(`- None (${task.lockfilePolicy}).`);
  } else {
    for (const sf of task.sharedFiles) {
      lines.push(`- ${sf} (${task.lockfilePolicy})`);
    }
  }
  lines.push("");
  lines.push("Do not.");
  for (const dn of task.doNotRules) {
    lines.push(`- ${dn}`);
  }
  lines.push("");
  lines.push("Done when.");
  for (const cmd of task.verificationCommands.innerLoopScoped) {
    lines.push(`- Inner verify: \`${cmd}\``);
  }
  for (const cmd of task.verificationCommands.waveOrCommitGate) {
    lines.push(`- Gate verify: \`${cmd}\``);
  }
  for (const cmd of task.verificationCommands.schemaAndDiagramChecks) {
    lines.push(`- Schema/diagram verify: \`${cmd}\``);
  }
  lines.push(`- Commit: ${task.commitRule}`);
  for (const cf of task.contextCarryForward) {
    lines.push(`- Carry-forward: ${cf}`);
  }
  lines.push("");
  lines.push("Stop.");
  for (const st of task.stopConditions) {
    lines.push(`- ${st}`);
  }

  let nonBlank = lines.filter((l) => l.trim().length > 0).length;
  while (nonBlank < minLines) {
    const idx = lines.indexOf("Do not.");
    const insertAt = idx >= 0 ? idx + 1 : lines.length - 1;
    lines.splice(insertAt, 0, `- Preserve all previously landed ${task.waveLabel} invariants and tests.`);
    nonBlank += 1;
  }
  if (nonBlank > maxLines) {
    const trimmed: string[] = [];
    let count = 0;
    for (const l of lines) {
      if (l.trim().length === 0) {
        trimmed.push(l);
        continue;
      }
      if (count < maxLines) {
        trimmed.push(l);
        count += 1;
      }
    }
    return trimmed.join("\n");
  }

  return lines.join("\n");
}

export class CombinationDagSynthesizer {
  synthesize(input: DagSynthesizerInput): CombinationPlan {
    const sizingTier: CombinationSizingTier =
      input.sizingTier ??
      (input.inventory.units.length >= 20 ? "L" : input.inventory.units.length >= 6 ? "M" : "S");

    const activeUnits = input.inventory.units.filter((u) => u.classification !== "superseded_empty");
    const milestoneIds = input.milestoneUnitIds ?? new Set<string>();

    const waveBuckets = new Map<number, { waveLabel: string; units: InventoryUnit[] }>();
    for (const unit of activeUnits) {
      const isMilestone = milestoneIds.has(unit.id);
      const { waveIndex, waveLabel } = classifyUnitWave(unit, isMilestone);
      const bucket = waveBuckets.get(waveIndex) ?? { waveLabel, units: [] };
      bucket.units.push(unit);
      waveBuckets.set(waveIndex, bucket);
    }

    const sortedWaves = [...waveBuckets.entries()].sort(([a], [b]) => a - b);
    const assignedFindings = new Set<string>();
    const tasks: CombinationTaskSpec[] = [];
    const waveSummaries: {
      waveIndex: number;
      waveLabel: string;
      milestoneCode?: string;
      taskIds: string[];
    }[] = [];

    let seq = 1;
    for (const [waveIndex, bucket] of sortedWaves) {
      const regular = bucket.units.filter((u) => !milestoneIds.has(u.id)).sort((a, b) => a.taskNumber.localeCompare(b.taskNumber));
      const milestones = bucket.units.filter((u) => milestoneIds.has(u.id)).sort((a, b) => a.taskNumber.localeCompare(b.taskNumber));

      const groups: InventoryUnit[][] = [];
      for (let i = 0; i < regular.length; i += 3) {
        groups.push(regular.slice(i, i + 3));
      }
      for (const m of milestones) {
        groups.push([m]);
      }

      const taskIdsInWave: string[] = [];
      for (const group of groups) {
        const taskCode = padTaskCode(seq);
        seq += 1;
        taskIdsInWave.push(taskCode);

        const groupUnitIds = new Set(group.map((u) => u.id));
        const isMilestoneGate = group.some((u) => milestoneIds.has(u.id));

        const groupFindings = input.findings.filter(
          (f) =>
            f.status === "CONFIRMED" &&
            !assignedFindings.has(f.id) &&
            f.unitIds.some((uid) => groupUnitIds.has(uid)),
        );
        for (const gf of groupFindings) assignedFindings.add(gf.id);

        const seamFixes = groupFindings
          .filter((f) => !f.isLocalDefect)
          .map((f) => ({
            findingId: f.id,
            summary: f.summary,
            producerSide: f.producerLocation,
            consumerSide: f.consumerLocation ?? f.producerLocation,
            exactEdit: f.exactEdit,
            proofAssertion: f.proofAssertion,
          }));

        const localDefects = groupFindings
          .filter((f) => f.isLocalDefect)
          .map((f) => ({
            findingId: f.id,
            location: f.producerLocation,
            exactEdit: f.exactEdit,
          }));

        const sharedSet = new Set<string>();
        for (const u of group) {
          for (const f of u.changedFiles) {
            if (f.endsWith("package.json") || f.endsWith("src/index.ts") || f.endsWith("tsconfig.json")) {
              sharedSet.add(f);
            }
          }
        }

        const touchesSecOrDb =
          groupFindings.some((f) => Boolean(f.touchesSecurityOrDb)) ||
          group.some((u) =>
            u.changedFiles.some((f) => f.includes("schema/") || f.includes("packages/db") || f.includes("packages/sandbox")),
          );

        const draftSpec: CombinationTaskSpec = {
          id: taskCode,
          waveIndex,
          waveLabel: bucket.waveLabel,
          title: isMilestoneGate
            ? `Milestone Gate (${group.map((u) => `Task ${u.taskNumber}`).join(", ")})`
            : `Integrate ${group.map((u) => `Task ${u.taskNumber}`).join(" + ")}`,
          riskTier: "std",
          isMilestoneGate,
          estimatedTouchesSecurityOrDb: touchesSecOrDb,
          unitBranches: group.map((u) => ({
            taskNum: u.taskNumber,
            branch: u.branch,
            shortSha: u.shortSha,
            mergeAction: u.classification === "already_merged" ? "already_ancestor" : "merge_no_ff",
            dirtyPatchIds: u.dirtyPatchIds,
            ownedRoots: u.changedFiles.slice(0, 3),
          })),
          architectureInvariants: [
            `AUTHORITY_ORDER Rank 1-3 contracts override any conflicting branch wording.`,
            `All ${group.length} unit(s) preserve NodeNext .js relative imports and strict TypeScript types.`,
          ],
          landNotes: [
            `Verify integration HEAD matches ledger before merging.`,
            `Apply any bound dirty patches via git apply --check followed by git apply.`,
          ],
          freezeContracts: [
            `Export public symbols through package src/index.ts barrel with import type for types.`,
          ],
          seamFixes,
          localDefects,
          sharedFiles: [...sharedSet],
          lockfilePolicy: sharedSet.has("package.json") ? "reconcile_once_in_wave" : "no_dep_edits",
          doNotRules: [
            `Do not bypass pre-commit hooks or use --no-verify.`,
            `Do not weaken existing tests or schema constraints.`,
          ],
          verificationCommands: {
            innerLoopScoped: ["pnpm typecheck", "pnpm test"],
            waveOrCommitGate: isMilestoneGate ? ["NODE_OPTIONS=--max-old-space-size=4096 pnpm lint"] : [],
            schemaAndDiagramChecks: touchesSecOrDb ? ["node schema/schema-test.js"] : [],
          },
          commitRule: `EF_HARNESS_MAINTAINER=1 git commit -m "integrate: ${taskCode} (${group.map((u) => u.taskNumber).join(",")})"`,
          contextCarryForward: [
            `${taskCode} landed ${group.map((u) => u.branch).join(", ")} cleanly on ${input.inventory.integrationBranch}.`,
          ],
          stopConditions: [
            `Halt immediately if an unlisted file conflict occurs or a Rank 1-3 contract disagrees.`,
          ],
        };

        const routed = computeCombinationRiskRoute(draftSpec);
        tasks.push({ ...draftSpec, riskTier: routed.route });
      }

      waveSummaries.push({
        waveIndex,
        waveLabel: bucket.waveLabel,
        ...(milestones.length > 0 ? { milestoneCode: `M${waveIndex}` } : {}),
        taskIds: taskIdsInWave,
      });
    }

    const unassignedFindings = input.findings.filter(
      (f) => f.status === "CONFIRMED" && !assignedFindings.has(f.id),
    );
    if (unassignedFindings.length > 0 && tasks.length > 0) {
      const last = tasks[tasks.length - 1]!;
      const extraSeams = unassignedFindings
        .filter((f) => !f.isLocalDefect)
        .map((f) => ({
          findingId: f.id,
          summary: f.summary,
          producerSide: f.producerLocation,
          consumerSide: f.consumerLocation ?? f.producerLocation,
          exactEdit: f.exactEdit,
          proofAssertion: f.proofAssertion,
        }));
      const extraLocals = unassignedFindings
        .filter((f) => f.isLocalDefect)
        .map((f) => ({
          findingId: f.id,
          location: f.producerLocation,
          exactEdit: f.exactEdit,
        }));
      tasks[tasks.length - 1] = {
        ...last,
        seamFixes: [...last.seamFixes, ...extraSeams],
        localDefects: [...last.localDefects, ...extraLocals],
      };
    }

    const blockers = input.resolutions.filter((r) => r.isUnresolvableBlocker);
    const contractAtlas = input.resolutions.map(
      (r) => `- ${r.findingId}: Rank ${r.resolvedByRank} (${r.authoritativeCitation}) -> ${r.canonicalClaim}`,
    );

    const renderedMarkdown = this.renderPlanMarkdown({
      goal: input.goal,
      sourcesRead: input.sourcesRead,
      inventory: input.inventory,
      contractAtlas,
      seamRegister: input.findings,
      waves: waveSummaries,
      blockers,
      tasks,
      sizingTier,
    });

    return {
      goal: input.goal,
      sourcesRead: input.sourcesRead,
      inventory: input.inventory,
      contractAtlas,
      seamRegister: input.findings,
      resolutions: input.resolutions,
      waves: waveSummaries,
      blockers,
      tasks,
      renderedMarkdown,
      sizingTier,
    };
  }

  private renderPlanMarkdown(input: {
    readonly goal: string;
    readonly sourcesRead: readonly string[];
    readonly inventory: InventoryScanResult;
    readonly contractAtlas: readonly string[];
    readonly seamRegister: readonly SeamFinding[];
    readonly waves: readonly { waveIndex: number; waveLabel: string; milestoneCode?: string; taskIds: readonly string[] }[];
    readonly blockers: readonly AuthorityResolutionResult[];
    readonly tasks: readonly CombinationTaskSpec[];
    readonly sizingTier: CombinationSizingTier;
  }): string {
    const sections: string[] = [];
    sections.push(`# Goal\n\n${input.goal}`);
    sections.push(`## Sources read\n\n${input.sourcesRead.map((s) => `- ${s}`).join("\n")}`);

    const invLines = input.inventory.units.map(
      (u) => `- ${u.taskNumber} | ${u.branch} | ${u.shortSha} | ${u.classification}`,
    );
    const exclLines = input.inventory.exclusions.map(
      (e) => `- ${e.taskNumber} | ${e.branch} | ${e.reason}`,
    );
    sections.push(
      `## Inventory\n\n${invLines.join("\n")}\n\n### Exclusions\n\n${exclLines.length > 0 ? exclLines.join("\n") : "- None"}`,
    );

    sections.push(
      `## Contract atlas\n\n${input.contractAtlas.length > 0 ? input.contractAtlas.join("\n") : "- No conflicts recorded."}`,
    );

    const seamLines = input.seamRegister.map(
      (f) => `- ${f.id} [${f.severity}] (${f.status}) ${f.summary} — ${f.producerLocation}`,
    );
    sections.push(`## Seam register\n\n${seamLines.length > 0 ? seamLines.join("\n") : "- None"}`);

    const waveLines = input.waves.map(
      (w) => `- ${w.waveLabel}: ${w.taskIds.join(", ")}`,
    );
    sections.push(`## Wave plan\n\n${waveLines.join("\n")}`);

    if (input.blockers.length > 0) {
      const blockerLines = input.blockers.map(
        (b) => `- ${b.findingId}: ${b.blockerDetail?.conflictingClaim ?? b.canonicalClaim}`,
      );
      sections.push(`## Blockers\n\n${blockerLines.join("\n")}`);
    }

    const taskBlocks = input.tasks.map((t) => renderTaskMarkdown(t, input.sizingTier));
    sections.push(`## Tasks\n\n${taskBlocks.join("\n\n")}`);

    return sections.join("\n\n");
  }
}

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseEmbedParams } from "../../src/app/embed.js";
import {
  parseCombinationSnapshot,
  renderCombinationTabSurface,
  type CombinationSnapshotView,
} from "../../src/app/combination-surface.js";
import { CENTER_TABS, isCenterTabId } from "../../src/shell/types.js";
import {
  createInitialOfficeCombinationVisualState,
  mapCombinationEventToOfficeVisuals,
} from "../../src/office/cast/combination-visuals.js";

const RENDERER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("renderer combination surface & office view (CB-25)", () => {
  it("registers combination tab in CENTER_TABS and supports ?embed=1&tab=combination&project=<id>", () => {
    expect(isCenterTabId("combination")).toBe(true);
    expect(CENTER_TABS.some((t) => t.id === "combination")).toBe(true);

    const embed = parseEmbedParams("?embed=1&tab=combination&project=proj-wave6&theme=dark");
    expect(embed).toEqual({
      tab: "combination",
      projectId: "proj-wave6",
      theme: "dark",
    });
  });

  it("renders empty state and full 12-point radar, C01..CN ledger, log, seams, handoff, and certificate", () => {
    const emptyHtml = renderCombinationTabSurface(null);
    expect(emptyHtml).toContain('data-combination-empty="true"');

    const snapshot: CombinationSnapshotView = {
      schema: "combination-surface@1",
      runId: "combo-1234",
      projectId: "proj-wave6",
      status: "certified",
      activeChunkId: null,
      tier0TokensSaved: 4200,
      llmTokensUsed: 350,
      radar: Array.from({ length: 12 }, (_, idx) => ({
        dimensionId: `dim-${idx + 1}`,
        label: `Dimension ${idx + 1}`,
        score: 100,
        status: "pass" as const,
        evidenceCount: idx + 1,
      })),
      chunks: [
        {
          id: "C01",
          title: "Contracts baseline",
          dependsOn: [],
          status: "completed",
          tier0TokensSaved: 2000,
          llmTokensUsed: 0,
        },
        {
          id: "C02",
          title: "UI & Office View",
          dependsOn: ["C01"],
          status: "completed",
          tier0TokensSaved: 2200,
          llmTokensUsed: 350,
        },
      ],
      findings: [
        {
          id: "F-001",
          category: "seam",
          severity: "blocker",
          title: "Missing barrel <script>alert(1)</script>",
          filePath: "packages/integrator/src/index.ts",
          line: 10,
          detail: "Export missing",
          resolved: true,
          resolution: "Added export",
        },
      ],
      logs: [
        {
          seq: 1,
          timestampMs: 1_700_000_000_000,
          level: "info",
          chunkId: "C01",
          message: "Completed C01 with Tier-0 automation",
        },
      ],
      handoff: {
        handoffId: "handoff-99",
        createdAtMs: 1_700_000_000_500,
        remainingChunks: [],
        unresolvedBlockers: [],
        sha256: "a".repeat(64),
        exportPath: null,
      },
      certificate: {
        certificateId: "cert-99",
        issuedAtMs: 1_700_000_001_000,
        digestSha256: "b".repeat(64),
        totalChunks: 2,
        completedChunks: 2,
        unresolvedBlockers: 0,
      },
    };

    const parsed = parseCombinationSnapshot(snapshot);
    expect(parsed?.runId).toBe("combo-1234");

    const html = renderCombinationTabSurface(snapshot);
    expect(html).toContain('data-combination-radar="true" data-radar-count="12"');
    expect(html).toContain('data-combination-ledger="true"');
    expect(html).toContain('data-tier0-tokens-saved="4200"');
    expect(html).toContain('data-llm-tokens-used="350"');
    expect(html).toContain('data-chunk-id="C01"');
    expect(html).toContain('data-chunk-id="C02"');
    expect(html).toContain('data-combination-seams="true"');
    expect(html).toContain('data-seam-id="F-001"');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain('data-combination-log="true"');
    expect(html).toContain('data-combination-handoff="true"');
    expect(html).toContain('data-combination-certificate="true"');
  });

  it("maps combination Channel-1 events to Office View visuals", () => {
    let state = createInitialOfficeCombinationVisualState();
    state = mapCombinationEventToOfficeVisuals(state, {
      type: "combination.scan.progress",
      payload: { runId: "combo-1", scannedCount: 6, totalCount: 12, currentTarget: "apps/renderer", findingsCount: 2 },
    });
    expect(state.auditorLaserSweep.active).toBe(true);
    expect(state.auditorLaserSweep.progressPct).toBe(50);

    state = mapCombinationEventToOfficeVisuals(state, {
      type: "combination.scout.ready",
      payload: { runId: "combo-1", chunkCount: 4, findingCount: 2 },
    });
    expect(state.prepScoutShuttle.active).toBe(true);
    expect(state.prepScoutShuttle.chunkCount).toBe(4);

    state = mapCombinationEventToOfficeVisuals(state, {
      type: "combination.chunk.completed",
      payload: { runId: "combo-1", chunkId: "C01", title: "Contracts", tier0TokensSaved: 1800, llmTokensUsed: 0 },
    });
    expect(state.tier0GreenConveyor.active).toBe(true);
    expect(state.tier0GreenConveyor.lastChunkId).toBe("C01");
    expect(state.waveProofLamp.lit).toBe(true);
    expect(state.waveProofLamp.color).toBe("green");

    state = mapCombinationEventToOfficeVisuals(state, {
      type: "combination.handoff.ready",
      payload: { runId: "combo-1", handoffId: "handoff-1", sha256: "c".repeat(64) },
    });
    expect(state.cloudHandoffSuitcase.ready).toBe(true);
    expect(state.cloudHandoffSuitcase.handoffId).toBe("handoff-1");
  });

  it("contains strictly zero node:* imports anywhere in apps/renderer/src", () => {
    const files = collectTsFiles(RENDERER_SRC);
    const offenders: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      if (/from\s+["']node:/.test(content) || /require\(\s*["']node:/.test(content)) {
        offenders.push(path.relative(RENDERER_SRC, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});

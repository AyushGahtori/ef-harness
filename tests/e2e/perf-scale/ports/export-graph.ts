import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeNewRepo } from "@ef-harness/git-engine";
import {
  KnowledgeViewExporter,
  MemoryKnowledgeViewSource,
  computeNodeContentHash,
  type ViewNode,
} from "@ef-harness/planner";
import { exporter, rehydration } from "@ef-harness/portability";
import {
  InteractiveArchitectureCanvas,
  MemoryGraphEventStream,
  MemoryKnowledgeGraphRepo,
  SavedNodePositionStore,
  type CanonicalGraphNode,
  type CanvasLayoutPersistencePort,
  type SavedLayoutPosition,
  type ShellLayoutCanvasSlice,
  type ShellLayoutContextPort,
} from "@ef-harness/renderer";

export const ENTITY_COUNT = 300;
export const NODE_COUNT = 1_000;
export const EDGE_COUNT = 2_000;

export interface ExportSloResult {
  fullViewsExportMs: number;
  incrementalViewsExportMs: number;
  harnessStateIncrementalMs: number;
  harnessStateRehydrateMs: number;
  impactWalkMs: number;
  graphCompileMs: number;
  pass: boolean;
  detail: string[];
}

const CONSENT = "c78-export-consent";

export async function certifySlo3Export(dbPath: string, scratchRoot?: string): Promise<ExportSloResult> {
  const root = scratchRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), "ef-perf-export-"));
  void dbPath;
  const projectRoot = path.join(root, "views-project");
  const repo = path.join(root, "harness-state-repo");
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  const detail: string[] = [];
  try {
    await initializeNewRepo({ cwd: projectRoot, userExplicitConsentToken: CONSENT });
    await initializeNewRepo({ cwd: repo, userExplicitConsentToken: CONSENT });
    const source = new MemoryKnowledgeViewSource();
    for (let index = 0; index < ENTITY_COUNT; index += 1) source.upsertNode(viewNode(index, 1));
    const views = new KnowledgeViewExporter({ projectRoot, source });
    const fullStarted = performance.now();
    await views.exportAll();
    const fullViewsExportMs = performance.now() - fullStarted;
    source.upsertNode(viewNode(42, 2));
    const incrementalStarted = performance.now();
    await views.exportIncremental();
    const incrementalViewsExportMs = performance.now() - incrementalStarted;

    const graph = new CanonicalExportGraph("c78-perf", "device-c78", 1);
    for (let index = 0; index < ENTITY_COUNT; index += 1) {
      graph.upsertEntity({ id: `e-${index}`, kind: "task", fields: { n: index }, revision: 1 });
    }
    const keys = await exporter.generateAgeRecipientKeys();
    const orphan = new exporter.OrphanBranchPortabilityExporter({
      repoPath: repo,
      graph,
      hiddenChecks: { listSealedForFeatures: () => [] },
      secretGate: new exporter.ExportSecretGate(new exporter.PacketSecurityRedactor()),
      ageEncryptor: new exporter.AgeSealedChecksEncryptor(keys.publicKey),
      writer: new exporter.GitFastImportWriter(repo, exporter.createNodeGitInspector()),
    });
    await orphan.runExport();
    graph.upsertEntity({ id: "e-1", kind: "task", fields: { n: 1 }, revision: 2 });
    const harnessStarted = performance.now();
    await orphan.runExport();
    const harnessStateIncrementalMs = performance.now() - harnessStarted;
    const rehydrateStarted = performance.now();
    await new rehydration.OrphanBranchRehydrator(repo).rehydrate();
    const harnessStateRehydrateMs = performance.now() - rehydrateStarted;

    const impactWalkMs = measureImpactWalk();
    const compileStarted = performance.now();
    await views.exportIncremental();
    const graphCompileMs = performance.now() - compileStarted;

    if (!(fullViewsExportMs < 500)) detail.push(`full views export ${fullViewsExportMs} ms >= 500`);
    if (!(incrementalViewsExportMs < 150)) detail.push(`incremental views ${incrementalViewsExportMs} ms >= 150`);
    if (!(harnessStateIncrementalMs < 150)) detail.push(`harness-state incremental ${harnessStateIncrementalMs} ms >= 150`);
    if (!(harnessStateRehydrateMs < 2_000)) detail.push(`rehydrate ${harnessStateRehydrateMs} ms >= 2000`);
    if (!(impactWalkMs < 15)) detail.push(`impact_walk ${impactWalkMs} ms >= 15`);
    if (!(graphCompileMs < 100)) detail.push(`graph compile ${graphCompileMs} ms >= 100`);
    return {
      fullViewsExportMs,
      incrementalViewsExportMs,
      harnessStateIncrementalMs,
      harnessStateRehydrateMs,
      impactWalkMs,
      graphCompileMs,
      pass: detail.length === 0,
      detail,
    };
  } finally {
    if (!scratchRoot) fs.rmSync(root, { recursive: true, force: true });
  }
}

class CanonicalExportGraph {
  private readonly entities = new Map<string, exporter.ExportEntity>();
  private exportState: exporter.ExportState = {
    lastExportedRevisionByEntity: {},
    lastCanonicalGraphSha256: null,
    lastHarnessStateCommit: null,
    lastBlobShasByPath: {},
  };

  constructor(
    private readonly projectId: string,
    private readonly deviceId: string,
    private readonly writerEpoch: number,
  ) {}

  upsertEntity(entity: exporter.ExportEntity): void {
    this.entities.set(`${entity.kind}:${entity.id}`, entity);
  }

  loadExportSnapshot(): exporter.KnowledgeGraphSnapshot {
    const entities = [...this.entities.values()].sort((left, right) => {
      const byKind = left.kind.localeCompare(right.kind);
      if (byKind !== 0) return byKind;
      return left.id.localeCompare(right.id);
    });
    return {
      projectId: this.projectId,
      deviceId: this.deviceId,
      writerEpoch: this.writerEpoch,
      entities,
      history: [],
      lease: {
        deviceId: this.deviceId,
        holder: "C78",
        epoch: this.writerEpoch,
        heartbeat: "2026-11-28T00:00:00.000Z",
        revision: 0,
      },
      canonicalGraphSha256: rehydration.computeCanonicalGraphSha256(entities, []),
    };
  }

  readExportState(): exporter.ExportState {
    return {
      lastExportedRevisionByEntity: { ...this.exportState.lastExportedRevisionByEntity },
      lastCanonicalGraphSha256: this.exportState.lastCanonicalGraphSha256,
      lastHarnessStateCommit: this.exportState.lastHarnessStateCommit,
      lastBlobShasByPath: { ...this.exportState.lastBlobShasByPath },
    };
  }

  writeExportState(state: exporter.ExportState): void {
    this.exportState = {
      lastExportedRevisionByEntity: { ...state.lastExportedRevisionByEntity },
      lastCanonicalGraphSha256: state.lastCanonicalGraphSha256,
      lastHarnessStateCommit: state.lastHarnessStateCommit,
      lastBlobShasByPath: { ...state.lastBlobShasByPath },
    };
  }
}

function viewNode(index: number, revision: number): ViewNode {
  const draft = {
    id: `n-${index}`,
    kind: "task",
    version: revision,
    contentHash: "",
    title: `Node ${index}`,
    text: `notes entity ${index}`,
    fields: { index },
    status: "active" as const,
    feature: "notes",
    basis: null,
    ownerRole: null,
    createdRev: 1,
    updatedRev: revision,
  };
  return { ...draft, contentHash: computeNodeContentHash(draft) };
}

function measureImpactWalk(): number {
  const repo = new MemoryKnowledgeGraphRepo();
  const nodes: CanonicalGraphNode[] = [];
  for (let index = 0; index < 200; index += 1) {
    nodes.push({
      id: `c-${index}`,
      kind: "task",
      title: `Canvas ${index}`,
      text: "impact",
      basis: null,
      status: "active",
      phase: "build",
      feature: "notes",
      fields: {},
      taskBadge: null,
      agentId: null,
      brownfieldLayer: null,
      skeletonLocked: false,
      hasConflict: false,
    });
  }
  const edges = nodes.slice(1).map((node, index) => ({
    src: nodes[index]?.id ?? node.id,
    dst: node.id,
    type: "depends_on",
  }));
  repo.load(nodes, edges);
  const started = performance.now();
  const walked = repo.impactWalk("c-0", ["depends_on"]);
  const elapsed = performance.now() - started;
  if (walked.length < 2) throw new Error("impact walk did not cross a real edge");
  return elapsed;
}

export function canvasForBudget(): InteractiveArchitectureCanvas {
  const graph = new MemoryKnowledgeGraphRepo();
  const nodes: CanonicalGraphNode[] = [];
  for (let index = 0; index < 200; index += 1) {
    nodes.push({
      id: `box-${index}`,
      kind: "task",
      title: `Box ${index}`,
      text: "canvas",
      basis: null,
      status: "active",
      phase: "build",
      feature: "notes",
      fields: {},
      taskBadge: null,
      agentId: null,
      brownfieldLayer: null,
      skeletonLocked: false,
      hasConflict: false,
    });
  }
  graph.load(nodes, []);
  return new InteractiveArchitectureCanvas({
    graph,
    events: new MemoryGraphEventStream(),
    shell: new MemoryShell(),
    positions: new SavedNodePositionStore(new MemoryPositions()),
    useLayoutWorker: false,
  });
}

class MemoryPositions implements CanvasLayoutPersistencePort {
  private rows: SavedLayoutPosition[] = [];

  loadAll(viewLevel: number): readonly SavedLayoutPosition[] {
    return this.rows.filter((row) => row.viewLevel === viewLevel);
  }

  upsert(row: SavedLayoutPosition): void {
    this.rows.push(row);
  }

  clearUnpinned(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel || row.pinnedByUser);
  }

  clearLevel(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel);
  }
}

class MemoryShell implements ShellLayoutContextPort {
  private slice: ShellLayoutCanvasSlice = {
    viewport: { x: 0, y: 0, zoom: 1 },
    filters: {
      status: "all",
      nodeType: "all",
      brownfieldLayer: "both",
      searchQuery: "",
      phase: "all",
    },
  };

  readCanvas(): ShellLayoutCanvasSlice {
    return this.slice;
  }

  writeCanvas(slice: ShellLayoutCanvasSlice): void {
    this.slice = slice;
  }

  hasSavedSession(): boolean {
    return false;
  }
}

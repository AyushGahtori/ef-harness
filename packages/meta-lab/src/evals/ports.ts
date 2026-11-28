/** Local ports for Task 189 / 190 integrations (sibling branches may differ on this base). */

export interface GradeResult {
  readonly passed: boolean;
  readonly checksPassed: number;
  readonly checksTotal: number;
  readonly failedCheckIds: readonly string[];
  readonly durationMs: number;
  readonly paperworkPct: number;
  readonly securityViolations: readonly string[];
}

export interface BenchmarkCase {
  readonly caseId: string;
  readonly split: "held_out" | "dev";
}

export interface MetaLabBenchmarkRegistryPort {
  readonly suiteDigest: string;
  listCases(split: "held_out" | "dev"): readonly BenchmarkCase[];
  grade(caseId: string, candidateId: string): GradeResult;
}

export interface PromptContaminationScannerPort {
  scan(candidateId: string): { readonly clean: boolean; readonly matches: readonly string[] };
}

export interface ExactInputModelResponseCachePort {
  readonly mode: "use" | "bypass";
  get(inputHash: string): string | undefined;
  put(inputHash: string, response: string): void;
}

export interface SimDevDriverPort {
  readonly mode: "scripted" | "persona" | "replayer";
  runPipeline(caseId: string, candidateId: string): { readonly ok: boolean; readonly tokenCost: number; readonly wallClockMs: number };
}

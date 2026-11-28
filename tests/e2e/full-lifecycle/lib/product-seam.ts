import { FrameCodec } from "@ef-harness/daemon";
import { ELECTRON_SECURITY_DEFAULTS } from "@ef-harness/desktop";
import { DeterministicOpeningReviewer } from "@ef-harness/discovery";
import { pipeline as investigationPipeline } from "@ef-harness/investigations";
import { ExactSchemaImporter } from "@ef-harness/intake";
import { countWhisperBpeTokens } from "@ef-harness/dictation";
import { l0Scan } from "@ef-harness/brownfield";
import { CompletionWaveController } from "@ef-harness/integrator";
import { CompliancePolicyLocks } from "@ef-harness/providers";
import { TokenBasedQuoteMatcher } from "@ef-harness/research-engine";
import { core } from "@ef-harness/runtime-adapters";
import { assertTimeout } from "@ef-harness/sandbox";
import { LocalReadinessCalculator } from "@ef-harness/spec-expansion";
import { StopEventStore } from "@ef-harness/steering";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { formatAgentOfficeTag } from "@ef-harness/renderer";
import { HeavyLaneSemaphore } from "@ef-harness/governor";
import { ciLoop, createMinGitRepoInspector } from "@ef-harness/ship-deploy";
import { DeterministicGraphCompiler, estimateTokens } from "@ef-harness/planner";

export const PRODUCT_PACKAGES = [
  "db",
  "ipc",
  "git-engine",
  "sandbox",
  "verifier",
  "discovery",
  "spec-expansion",
  "research-engine",
  "intake",
  "brownfield",
  "dictation",
  "planner",
  "integrator",
  "steering",
  "governor",
  "providers",
  "runtime-adapters",
  "ship-deploy",
  "investigations",
  "portability",
  "daemon",
  "desktop",
  "renderer",
] as const;

export function runProductSeam(): { readonly packages: number; readonly caseRenameCommands: readonly string[] } {
  const review = new DeterministicOpeningReviewer().review("I would like to build a notes CLI.", null);
  if (review.evidence.length < 1) throw new Error("discovery opening review produced no evidence");

  const timeout = assertTimeout("command", 30_000);
  if (timeout !== 30_000) throw new Error("sandbox command timeout was rewritten");

  const leaf = verifierLeafAudit({
    taskId: "T-c78",
    files: [{ path: "src/cli.mjs", status: "added", afterText: "export {}\n" }],
  });
  if (leaf.taskId !== "T-c78") throw new Error("verifier leaf audit dropped the task id");

  const readiness = new LocalReadinessCalculator().calculate({
    settledExplicit: 4,
    settledDerived: 0,
    settledDelegated: 0,
    settledDefaulted: 0,
    pendingVerification: 0,
    openMustAsk: 0,
    openStandard: 0,
    partial: 0,
    missing: 0,
    conflict: 0,
    deferred: 0,
    notApplicable: 0,
    activeDenominator: 4,
    transitivePrereqsMet: true,
  });
  if (!readiness.isReadyToPlan) throw new Error("spec expansion readiness rejected a settled slice");

  const quote = new TokenBasedQuoteMatcher().match(
    "greenfield lifecycle quote",
    "the greenfield lifecycle quote is on the page",
  );
  if (!quote.accepted) throw new Error(`research quote matcher rejected the quote: ${quote.reason}`);

  const imported = new ExactSchemaImporter().importSource({
    filename: "openapi.json",
    text: JSON.stringify({
      openapi: "3.1.0",
      paths: { "/appointments": { post: { operationId: "createAppointment", responses: { "201": { description: "created" } } } } },
    }),
  });
  if (!imported.ok) throw new Error("intake schema import failed");

  if (l0Scan.isSensitivePath("src/main.ts")) {
    throw new Error("brownfield sensitive-path scan marked a source file");
  }

  if (countWhisperBpeTokens("greenfield lifecycle") < 1) throw new Error("dictation tokenizer returned no tokens");

  const compiler = new DeterministicGraphCompiler();
  if (typeof compiler.compile !== "function") throw new Error("planner graph compiler is missing compile");
  if (estimateTokens("greenfield lifecycle") < 1) throw new Error("planner token estimate collapsed");

  const wave = new CompletionWaveController();
  wave.close();

  const stops = new StopEventStore();
  stops.close();

  const lane = new HeavyLaneSemaphore(16_384, "GREEN");
  if (lane.permitCap < 1) throw new Error("governor heavy lane permit cap collapsed");

  const decision = new CompliancePolicyLocks().inspectCredential({ sourcePath: "notes.txt" });
  if (typeof decision.allowed !== "boolean") throw new Error("provider compliance decision was not boolean");

  const catalog = core.supervisionCatalog();
  if (typeof catalog !== "object" || catalog === null) throw new Error("runtime adapter catalog missing");

  const card = investigationPipeline.symptomCardFromIntake({
    title: "preview port clash",
    observedBehavior: "two projects asked for the same preview port",
    expectedBehavior: "each project receives a distinct lease",
    reproductionSteps: ["open project A", "open project B"],
    affectedUrlsOrRoutes: [],
    mappedStackFrames: [],
    failingHttpRequests: [],
    suspectedDomainTags: [],
    missingReproInfo: [],
    severity: "low",
  });
  if (card.title !== "preview port clash") throw new Error("investigations symptom card dropped the title");

  const frame = FrameCodec.encodeJson(new TextEncoder().encode("{}"));
  if (frame.byteLength < 6) throw new Error("daemon frame codec dropped the payload");

  if (!ELECTRON_SECURITY_DEFAULTS.contextIsolation || ELECTRON_SECURITY_DEFAULTS.nodeIntegration) {
    throw new Error("desktop security defaults drifted");
  }

  const tag = formatAgentOfficeTag("A0014", "print the notes page");
  if (tag.text.length < 1) throw new Error("renderer office tag was empty");

  const repair = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => ["src/components/Header.tsx"],
  });
  const planned = repair.planTwoStepCaseRename("src/components/Header.tsx", "src/components/header.tsx");
  if (planned.kind !== "two_step_git_mv" || planned.commands.length !== 2) {
    throw new Error("linux case repair did not plan a two-step git mv");
  }
  if (!planned.commands[0]?.includes("src/components/Header.tsx")) {
    throw new Error("two-step git mv stripped the nested path");
  }
  if (!planned.commands[1]?.includes("src/components/header.tsx")) {
    throw new Error("two-step git mv dropped the destination nested path");
  }

  const inspector = createMinGitRepoInspector();
  if (typeof inspector.lsRemote !== "function" || typeof inspector.diffNameOnly !== "function") {
    throw new Error("ship deploy MinGit inspector is incomplete");
  }

  return { packages: PRODUCT_PACKAGES.length, caseRenameCommands: planned.commands };
}

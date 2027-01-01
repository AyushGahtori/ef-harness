// Test helper: the stand-in model when it behaves. It reads which stage is asking from the prompt and answers in the
// closed shape that stage accepts.
import { advertisedRequirementIds } from "@ef-harness/planner";
import type { ModelRequest } from "./scripted-host.js";

const json = (value: unknown) => ({ text: JSON.stringify(value) });

function dataBlock(text: string, source: string): string {
  const match = new RegExp(`<data source="${source}">\\r?\\n([\\s\\S]*?)\\r?\\n</data>`).exec(text);
  return (match?.[1] ?? "").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

export function goodAnswer(request: ModelRequest): { text: string } {
  const { text, role } = request;
  if (text.includes("prompt_id: opening-review@1")) return json({ rubrics: [], follow_up: null, domains: [] });
  if (text.includes("prompt_id: batch-resolve@1")) {
    const criteria = JSON.parse(dataBlock(text, "criteria") || "[]") as { id: string; questionId: string }[];
    return json({
      proposals: criteria.map((criterion) => ({
        criterion: criterion.id, question: criterion.questionId, status: "missing", basis: null, value: null, evidence: [],
        rule: null, premises: [], delegation: null, conflict: null, missing_detail: `Clarify ${criterion.id}`,
      })),
      proposed_gaps: [],
    });
  }
  if (text.includes("prompt_id: clarify@1")) {
    const question = JSON.parse(dataBlock(text, "question")) as { question_id: string; criterion: string };
    const options = JSON.parse(dataBlock(text, "options")) as { id: string; label: string; recommended?: boolean }[];
    return json({
      question_id: question.question_id,
      criterion: question.criterion,
      text: `For the standup app, how should we handle ${question.criterion}?`,
      options: options.map((option) => ({ id: option.id, label: option.label, recommended: option.recommended === true })),
      free_text: true,
    });
  }
  if (/You are (?:architecture|task)-walk@1/.test(text)) return json({ findings: [] });
  if (role === "worker") return json(worker(text));
  if (role === "architect") return json(architecture(advertisedRequirementIds(text)));
  if (text.includes("executing oracle-author@1")) {
    const input = jsonTurn(request.turns);
    if (input) return json(oracle(input.requirements));
  }
  if (text.includes("executing feature-planner@1")) {
    const input = jsonTurn(request.turns);
    if (input) return json(featurePlan(input));
  }
  // The last review of the finished code: a reviewer that found nothing still has to answer in full.
  if (text.includes("final-project-auditor@1")) return json({ missing: [], stubbed: [], unhandled_edge_cases: [], weak_checks: [], verdict: "complete" });
  return { text: "{}" };
}

/** The stage input a model request carries as its JSON turn: the requirements, and for a feature its id. */
export interface StageInput {
  readonly requirements: { readonly id: string; readonly trivial?: boolean }[];
  readonly featureId: string;
}

/** The newest turn that is a whole JSON object (the stage's input). */
export function jsonTurn(turns: readonly string[]): StageInput | null {
  for (const turn of turns) {
    if (!turn.trimStart().startsWith("{")) continue;
    try {
      const parsed = JSON.parse(turn);
      if (Array.isArray(parsed.requirements)) return parsed as StageInput;
    } catch {
      // Not the input turn.
    }
  }
  return null;
}

const source = (file: string, brief: string): string => {
  const name = /([^/]+)\.ts$/.exec(file)?.[1] ?? "value";
  if (name === "index") {
    return [...plannedSteps].sort().map((step) => `export * from "./${step}.ts";`).join("\n") + '\nexport * from "./contracts/auth-session.ts";\n';
  }
  if (file.startsWith("tests/") || file.startsWith("e2e/")) return 'import { test } from "node:test";\n\ntest("the task has a test of its own", () => {});\n';
  const exported = name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  // A check the planner added itself: the brief's assertion is the only place the expected value is said.
  if (file.includes("/contracts/")) {
    const expected = /expect\(result\)\.toBe\("([^"]*)"\)/.exec(brief)?.[1] ?? "unknown";
    return `export function ${exported}(): string {\n  return "${expected}";\n}\n`;
  }
  return `export function ${exported}(value: string = "x"): string {\n  return \`${exported}:\${value}\`;\n}\n`;
};

/** The coding model: writes every file the task may change, then hands the work in. */
/** The step a worker is at: one more than it has done. The prompt only grows, and holds one `step N tool=` row for each. */
export function nextStep(text: string): number {
  return [...text.matchAll(/^step \d+ tool=/gm)].length + 1;
}

function worker(text: string) {
  const step = nextStep(text);
  const scope = [...text.matchAll(/^write scope (.+)$/gm)].at(-1)?.[1] ?? "";
  // The last wiring task may change the app's entry files, which exist: a real worker edits those or adds its end to
  // end test. This one adds the test, a new file.
  const files = scope.includes("e2e/**") ? ["e2e/journey.test.ts"] : scope.split(/[,\s]+/).filter((file) => file.endsWith(".ts"));
  const calls =
    step === 1 && files.length > 0
      ? files.map((file) => ({ name: "write_new_file", arguments: { path: file, content: source(file, text) } }))
      : [{ name: "harness.submit_candidate", arguments: {} }];
  return { say: "ok", tool_calls: calls };
}

/** The steps the plan really has: how many depends on how many requirements the app got. */
export const plannedSteps = new Set<string>();

const stepName = (requirementId: string): string => {
  const name = `standup${String(Number(/\d+$/.exec(requirementId)?.[0] ?? "1"))}`;
  plannedSteps.add(name);
  return name;
};

/** The hidden cases: the same function, called with three different inputs. */
function oracle(requirements: { id: string; trivial?: boolean }[]) {
  const cases = [["happy", "Ada"], ["boundary", "a"], ["negative", "not a note"]] as const;
  return {
    schema: "oracle-author@1",
    held_back: requirements
      .filter((requirement) => !requirement.trivial)
      .flatMap((requirement) => {
        const name = stepName(requirement.id);
        return cases.map(([diversity, given]) => ({
          check_id: `sealed-${name}-${diversity}`,
          requirement_ids: [requirement.id],
          input: given,
          expected: `"${name}:${given}"`,
          rule_id: null,
          diversity,
          kind: "unit",
          // The sealer refuses a bare "src/..." path in a hidden check; the "./" form names the same file.
          entry_point: `./src/core/${name}.ts`,
          export_name: name,
          assertion: `expect(${name}(${JSON.stringify(given)})).toBe("${name}:${given}")`,
        }));
      }),
    rubrics: [],
  };
}

/** One small function per requirement, wired by one index file. Each is checked by calling it. */
function featurePlan(input: { featureId: string; requirements: { id: string }[] }) {
  const leaves = input.requirements.map((requirement) => {
    const name = stepName(requirement.id);
    const file = `src/core/${name}.ts`;
    const check = unitCheck(`visible-${name}`, [requirement.id], file, name);
    return {
      id: `task-${name}`,
      goal: `Add the standup step ${name}`,
      files: [file],
      touches: ["route"],
      requirements: [requirement.id],
      depends_on: [],
      level: "Junior",
      behaviors: [`${name} returns its input tagged with its name`],
      task_type: "leaf",
      checks: [check],
      contract_ids: [],
      entity_ids: [],
      exports: [name],
    };
  });
  const journey = unitCheck("journey-core", [], "src/core/index.ts", "standup1");
  return {
    schema: "feature-planner@1",
    tasks: leaves,
    wiring_tasks: [],
    journey_check: journey,
    feature_integration: {
      id: "core-feature-integration",
      goal: "Wire the standup steps together",
      files: ["src/core/index.ts"],
      touches: ["route"],
      requirements: [],
      level: "Senior",
      behaviors: ["Export every standup step from the feature entry"],
      task_type: "feature_integration",
      checks: [journey],
      contract_ids: [],
      entity_ids: [],
    },
  };
}

function unitCheck(id: string, requirementIds: string[], file: string, exportName: string) {
  return {
    id,
    kind: "unit",
    requirement_ids: requirementIds,
    visibility: "visible",
    entry_point: file,
    export_name: exportName,
    example: { input: "x", expected: `"${exportName}:x"`, assertion: `expect(${exportName}("x")).toBe("${exportName}:x")` },
  };
}

function architecture(requirementIds: readonly string[]) {
  return {
    components: [{ id: "component:web-app", name: "web-app", boundary: "Single browser surface that renders the whole app.", action: "keep" }],
    entities: [],
    contracts: [],
    rules: [],
    conventions: ["All persistent state lives in browser-local storage under one namespace."],
    env_manifest: [],
    risks: [],
    topology: { directories: ["src"], packages: [{ name: "app", path: ".", runtime: "browser" }] },
    stack: [{ name: "TypeScript", version: "5", boundary: "Application code." }],
    auth: { model: "local-profile", tenant: "single-browser", session: "Local browser state with no remote login.", contract_id: "contract:auth-session" },
    feature_map: [{ id: "F-Core", title: "Core app surface", depends_on: [], requirements: requirementIds, owns: [] }],
    seams: [],
    diagrams: [
      { id: "diagram:context", kind: "context", source: "flowchart LR\n  Team[Team member] --> App[Standup app]" },
      { id: "diagram:data-flow", kind: "data_flow", source: "flowchart TD\n  Core[F-Core] --> Store[(Local storage)]" },
    ],
    adrs: [],
    events: [],
    routes: [{ kind: "page_route", value: "/", owner: "F-Core" }],
    error_envelope: "The UI surfaces a retry action when local storage writes fail.",
    response_convention: "Modules return typed { ok, data } results.",
    rewrites: [],
  };
}

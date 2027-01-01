// Test helper: the scripted model with several features, whose plan can be changed between two planning runs.
import { goodAnswer, jsonTurn, nextStep } from "./good-model.js";
import type { Answer, ModelRequest, Said } from "./scripted-host.js";

export interface Shape {
  /** Feature slugs, each one depending on the one before it. */
  readonly features: readonly string[];
}

export const FIRST: Shape = { features: ["alpha", "beta", "gamma"] };
/** gamma dropped, beta renamed to delta, epsilon added. */
export const SECOND: Shape = { features: ["alpha", "delta", "epsilon"] };

export const featureId = (slug: string): string => `F-${slug[0]!.toUpperCase()}${slug.slice(1)}`;

const numberOf = (requirementId: string): number => Number(/\d+$/.exec(requirementId)?.[0] ?? "1");
const stepName = (requirementId: string): string => `standup${String(numberOf(requirementId))}`;

export function replanModel(options: { readonly fail?: () => string | null } = {}) {
  // `extraField`: the feature whose table has one more column and whose steps ask for one thing more.
  const state = { shape: FIRST, silentWorkers: false, extraField: null as string | null, unmet: null as string | null };
  const steps = new Map<string, Set<string>>();

  const reply = (value: unknown): Said => ({ text: JSON.stringify(value) });

  const answer: Answer = (request: ModelRequest) => {
    const { text, role } = request;
    if (role === "worker") {
      if (state.silentWorkers) return "silent";
      const listed = ([...text.matchAll(/^write scope (.+)$/gm)].at(-1)?.[1] ?? "").split(/[,\s]+/).filter((file) => file.endsWith(".ts"));
      // The last wiring task adds its end to end test: the entry files it may change exist already.
      const scope = /e2e\/\*\*/.test([...text.matchAll(/^write scope (.+)$/gm)].at(-1)?.[1] ?? "") ? ["e2e/journey.test.ts"] : listed;
      const failing = options.fail?.() ?? null;
      if (failing !== null && scope.some((file) => file.endsWith(`/${failing}.ts`))) return reply({ say: "no", tool_calls: [{ name: "harness.submit_candidate", arguments: {} }] });
      const step = nextStep(text);
      const calls = step === 1 && scope.length > 0
        ? scope.map((file) => ({ name: "write_new_file", arguments: { path: file, content: source(file, text) } }))
        : [{ name: "harness.submit_candidate", arguments: {} }];
      return reply({ say: "ok", tool_calls: calls });
    }
    if (role === "architect") {
      const base = JSON.parse((goodAnswer(request) as { text: string }).text) as { feature_map?: unknown; [key: string]: unknown };
      if (!Array.isArray(base.feature_map)) return undefined;
      const firstFeature = base.feature_map[0] as { requirements: string[] };
      const ids = firstFeature.requirements.slice().sort((a, b) => numberOf(a) - numberOf(b));
      const { features } = state.shape;
      const owner = new Map(ids.map((id, index) => [id, features[index % features.length]!]));
      base.feature_map = features.map((slug, index) => ({
        id: featureId(slug),
        title: `The ${slug} part`,
        depends_on: index === 0 ? [] : [featureId(features[index - 1]!)],
        requirements: ids.filter((id) => owner.get(id) === slug),
        owns: [],
      }));
      base.entities = features.map((slug) => ({
        id: `entity:${slug}_note`, table: `${slug}_notes`, owner: featureId(slug), relations: [],
        fields: [{ name: "id", type: "text", required: true, unique: true }, { name: "body", type: "text", required: true }, ...(state.extraField === slug ? [{ name: "title", type: "text", required: false }] : [])],
      }));
      base.routes = [{ kind: "page_route", value: "/", owner: featureId(features[0]!) }];
      base.diagrams = [
        { id: "diagram:context", kind: "context", source: "flowchart LR\n  Team[Team member] --> App[Standup app]" },
        { id: "diagram:data-flow", kind: "data_flow", source: `flowchart TD\n${features.map((slug, index) => `  N${String(index)}[${featureId(slug)}] --> Store[(Local storage)]`).join("\n")}` },
      ];
      return reply(base);
    }
    if (text.includes("executing oracle-author@1") && jsonTurn(request.turns)) {
      const base = JSON.parse((goodAnswer(request) as { text: string }).text) as { held_back: { entry_point: string; requirement_ids: string[] }[] };
      // Hidden checks are written per feature, and name a file in that feature's folder.
      const input = jsonTurn(request.turns) as { featureId?: string };
      for (const check of base.held_back) check.entry_point = `./src/${input.featureId?.slice(2).toLowerCase() ?? "alpha"}/${stepName(check.requirement_ids[0]!)}.ts`;
      return reply(base);
    }
    if (text.includes("executing feature-planner@1")) {
      const input = jsonTurn(request.turns);
      if (input) return reply(featurePlan(input));
    }
    return undefined;
  };

  function source(file: string, brief: string): string {
    if (file.startsWith("tests/") || file.startsWith("e2e/")) return 'import { test } from "node:test";\n\ntest("the task has a test of its own", () => {});\n';
    const [, slug, name] = /src\/([^/]+)\/(?:.*\/)?([^/]+)\.ts$/.exec(file) ?? [];
    if (name === "index") return `${[...(steps.get(slug!) ?? [])].sort().map((step) => `export * from "./${step}.ts";`).join("\n")}\n`;
    const exported = (name ?? "value").replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
    if (file.includes("/contracts/")) {
      return `export function ${exported}(): string {\n  return "${/expect\(result\)\.toBe\("([^"]*)"\)/.exec(brief)?.[1] ?? "unknown"}";\n}\n`;
    }
    return `export function ${exported}(value: string = "x"): string {\n  return \`${exported}:\${value}\`;\n}\n`;
  }

  function featurePlan(input: { featureId: string; requirements: { id: string }[] }) {
    const slug = input.featureId.slice(2).toLowerCase();
    const mark = state.unmet === slug ? "!" : "";
    const unit = (id: string, requirementIds: string[], file: string, name: string) => ({
      id, kind: "unit", requirement_ids: requirementIds, visibility: "visible", entry_point: file, export_name: name,
      // `unmet`: a feature whose checks now expect what its code does not give, and no worker of the stand-in writes.
      example: { input: "x", expected: `"${name}:x${mark}"`, assertion: `expect(${name}("x")).toBe("${name}:x${mark}")` },
    });
    const own = new Set<string>();
    steps.set(slug, own);
    const leaves = input.requirements.map((requirement) => {
      const name = stepName(requirement.id);
      own.add(name);
      const file = `src/${slug}/${name}.ts`;
      return {
        id: `task-${slug}-${name}`, goal: `Add the ${slug} step ${name}`, files: [file], touches: ["route"], requirements: [requirement.id],
        depends_on: [], level: "Junior", behaviors: [`${name} returns its input tagged with its name${state.extraField === slug ? ", also an input with spaces" : ""}`], task_type: "leaf",
        checks: [unit(`visible-${slug}-${name}`, [requirement.id], file, name)], contract_ids: [], entity_ids: own.size === 1 ? [`entity:${slug}_note`] : [], exports: [name],
      };
    });
    const journey = unit(`journey-${slug}`, [], `src/${slug}/index.ts`, [...own][0] ?? "standup1");
    return {
      schema: "feature-planner@1", tasks: leaves, wiring_tasks: [], journey_check: journey,
      feature_integration: {
        id: `${slug}-feature-integration`, goal: `Wire the ${slug} steps together`, files: [`src/${slug}/index.ts`], touches: ["route"], requirements: [],
        level: "Senior", behaviors: [`Export every ${slug} step from the feature entry`], task_type: "feature_integration",
        checks: [journey], contract_ids: [], entity_ids: [],
      },
    };
  }

  return { answer, state };
}

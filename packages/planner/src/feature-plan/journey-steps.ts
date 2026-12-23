/** What a person does with a finished feature, step by step. The feature planner writes it; the build runs it. */
export type JourneyStep =
  | { readonly do: "goto"; readonly path: string }
  | { readonly do: "fill"; readonly target: string; readonly value: string }
  | { readonly do: "click"; readonly target: string }
  | { readonly do: "expectText"; readonly text: string }
  | { readonly do: "reload" }
  | { readonly do: "request"; readonly method: string; readonly path: string; readonly body?: string }
  | { readonly do: "expectStatus"; readonly status: number }
  | { readonly do: "expectBody"; readonly contains: string };

const MAX_STEPS = 30;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const ASSERTIONS = new Set<JourneyStep["do"]>(["expectText", "expectStatus", "expectBody"]);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
// "//host" and "/\host" start with a slash and still name another server.
const pathOf = (value: unknown): string => (/^\/(?![\/\\])/.test(text(value)) ? text(value) : "");

function stepOf(value: unknown): JourneyStep | null {
  if (value === null || typeof value !== "object") return null;
  const step = value as Record<string, unknown>;
  switch (step.do) {
    case "goto":
      return pathOf(step.path) ? { do: "goto", path: pathOf(step.path) } : null;
    case "fill":
      return text(step.target) && typeof step.value === "string" ? { do: "fill", target: text(step.target), value: step.value } : null;
    case "click":
      return text(step.target) ? { do: "click", target: text(step.target) } : null;
    case "expectText":
      return text(step.text) ? { do: "expectText", text: text(step.text) } : null;
    case "reload":
      return { do: "reload" };
    case "request": {
      const method = text(step.method).toUpperCase();
      if (!METHODS.has(method) || !pathOf(step.path)) return null;
      const body = step.body === undefined || step.body === null ? undefined : typeof step.body === "string" ? step.body : JSON.stringify(step.body);
      return { do: "request", method, path: pathOf(step.path), ...(body === undefined ? {} : { body }) };
    }
    case "expectStatus":
      return Number.isInteger(Number(step.status)) && Number(step.status) >= 100 ? { do: "expectStatus", status: Number(step.status) } : null;
    case "expectBody":
      return text(step.contains) ? { do: "expectBody", contains: text(step.contains) } : null;
    default:
      return null;
  }
}

/**
 * The steps a model wrote, or none. A journey with a step that cannot be run, or with nothing it expects, proves
 * nothing, so it is dropped whole and the feature is reported as not behaviour-tested.
 */
export function parseJourneySteps(value: unknown): JourneyStep[] {
  if (!Array.isArray(value) || value.length > MAX_STEPS) return [];
  const steps = value.map(stepOf);
  if (steps.some((step) => step === null)) return [];
  const all = steps as JourneyStep[];
  return all.some((step) => ASSERTIONS.has(step.do)) ? all : [];
}

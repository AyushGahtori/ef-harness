/** What a person does with a finished feature, step by step. The feature planner writes it; the build runs it. */
export type JourneyStep =
  | { readonly do: "goto"; readonly path: string }
  | { readonly do: "fill"; readonly target: string; readonly value: string }
  | { readonly do: "click"; readonly target: string }
  | { readonly do: "expectText"; readonly text: string }
  | { readonly do: "reload" }
  /** `{id}` in the path is the id of the last answer that had one. `cookie: "before"` sends the cookie as it was before a sign-out replaced it. */
  | { readonly do: "request"; readonly method: string; readonly path: string; readonly body?: string; readonly cookie?: "before" }
  | { readonly do: "expectStatus"; readonly status: number }
  | { readonly do: "expectBody"; readonly contains: string }
  | { readonly do: "expectNoBody"; readonly contains: string }
  | { readonly do: "expectNoText"; readonly text: string }
  | { readonly do: "expectGone"; readonly target: string }
  | { readonly do: "expectChecked"; readonly target: string; readonly checked: boolean }
  | { readonly do: "expectValue"; readonly target: string; readonly value: string }
  | { readonly do: "expectCount"; readonly target: string; readonly count: number }
  /** These appear in this order, on the page or in the last answer. */
  | { readonly do: "expectOrder"; readonly texts: readonly string[] }
  /** Runs the project's command (its package.json `bin`) in an empty folder that holds `files`. */
  | { readonly do: "run"; readonly args: readonly string[]; readonly files?: Readonly<Record<string, string>> }
  | { readonly do: "expectExit"; readonly code: number };

/** Proving what a feature does takes a second look after each thing done. */
export const MOST_STEPS = 60;
const MAX_FILE_CHARS = 20_000;
/** A plain file name: nothing written for a command leaves its own folder. */
const FILE_NAME = /^(?!\.\.?$)[\w.-]{1,80}$/;
/** An argument that names a place outside the command's own folder. */
const OUTSIDE = /(?:^|=)(?:[\\/]|[A-Za-z]:|~)|(?:^|[=\\/])\.\.(?:[\\/]|$)/;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const ASSERTIONS = new Set<JourneyStep["do"]>([
  "expectText",
  "expectStatus",
  "expectBody",
  "expectNoBody",
  "expectNoText",
  "expectGone",
  "expectChecked",
  "expectValue",
  "expectCount",
  "expectOrder",
  "expectExit",
]);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
// "//host" and "/\host" start with a slash and still name another server.
const pathOf = (value: unknown): string => (/^\/(?![\/\\])/.test(text(value)) ? text(value) : "");
const wholeNumber = (value: unknown): number | null => ((typeof value === "number" || typeof value === "string") && /^\d+$/.test(String(value).trim()) ? Number(value) : null);

/** The files a command step needs, or null when one of them cannot be written safely. */
function filesOf(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  const safe = entries.every(([name, content]) => FILE_NAME.test(name) && typeof content === "string" && content.length <= MAX_FILE_CHARS);
  return safe && entries.length <= 5 ? (Object.fromEntries(entries) as Record<string, string>) : null;
}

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
      return { do: "request", method, path: pathOf(step.path), ...(body === undefined ? {} : { body }), ...(step.cookie === "before" ? { cookie: "before" as const } : {}) };
    }
    case "expectStatus":
      return Number.isInteger(Number(step.status)) && Number(step.status) >= 100 ? { do: "expectStatus", status: Number(step.status) } : null;
    case "expectBody":
    case "expectNoBody":
      return text(step.contains) ? { do: step.do, contains: text(step.contains) } : null;
    case "expectNoText":
      return text(step.text) ? { do: "expectNoText", text: text(step.text) } : null;
    case "expectGone":
      return text(step.target) ? { do: "expectGone", target: text(step.target) } : null;
    case "expectChecked":
      return text(step.target) && typeof step.checked === "boolean" ? { do: "expectChecked", target: text(step.target), checked: step.checked } : null;
    case "expectValue":
      return text(step.target) && typeof step.value === "string" ? { do: "expectValue", target: text(step.target), value: step.value } : null;
    case "expectCount": {
      const count = wholeNumber(step.count);
      return text(step.target) && count !== null ? { do: "expectCount", target: text(step.target), count } : null;
    }
    case "expectOrder": {
      const texts = Array.isArray(step.texts) ? step.texts.map(text) : [];
      return texts.length >= 2 && texts.every((item) => item !== "") ? { do: "expectOrder", texts } : null;
    }
    case "run": {
      const files = filesOf(step.files);
      if (!Array.isArray(step.args) || !step.args.every((arg) => typeof arg === "string" && !OUTSIDE.test(arg)) || files === null) return null;
      return { do: "run", args: step.args as string[], ...(Object.keys(files).length === 0 ? {} : { files }) };
    }
    case "expectExit": {
      const code = wholeNumber(step.code);
      return code === null ? null : { do: "expectExit", code };
    }
    default:
      return null;
  }
}

/**
 * The steps a model wrote, or none. A journey with a step that cannot be run, or with nothing it expects, proves
 * nothing, so it is dropped whole and the feature is reported as not behaviour-tested.
 */
export function parseJourneySteps(value: unknown): JourneyStep[] {
  if (!Array.isArray(value) || value.length > MOST_STEPS) return [];
  const steps = value.map(stepOf);
  if (steps.some((step) => step === null)) return [];
  const all = steps as JourneyStep[];
  return all.some((step) => ASSERTIONS.has(step.do)) ? all : [];
}

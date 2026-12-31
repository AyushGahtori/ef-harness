import {
  KERNEL_RULES_TEXT,
  LocalSixZoneContextBuilder,
  createDefaultModelProfileRegistry,
  type ConversationMessage,
  type ModelProfile,
  type ModelTurnRequest,
  type ToolDefinition,
} from "@ef-harness/worker-loop";

/**
 * A 25-step leaf-worker run for the cache gate. Its packet, tools and results are sized like a real coding task, and
 * its working memory, steer and nudges change on a fixed schedule, so the gate sees every kind of change.
 */

type ContextBuildInput = Parameters<LocalSixZoneContextBuilder["buildRequest"]>[0];

export const RUN_STEPS = 25;

const BASE_MUSTS = [
  "MUST-1 Render one card per profile with name, age, breed, size, and the shelter name; keep the layout usable at 360 pixels wide.",
  "MUST-2 A swipe right sends a match request through the existing api client and shows the request as pending until the server answers.",
  "MUST-3 A swipe left hides the profile for thirty days by writing the hide record through the storage module, never directly.",
  "MUST-4 Every swipe has a button with the same effect, with a visible focus ring and an accessible name.",
  "MUST-5 The deck loads the next page of profiles when fewer than five cards remain, and never shows a profile twice in one session.",
  "MUST-6 Network errors keep the current card on screen and show a retry message; no error is swallowed.",
  "MUST-7 Images are loaded lazily and carry alt text from the profile record; a missing photo shows the shelter logo.",
  "MUST-8 The deck reads filters (size, age range, distance) from the search store and reloads when they change.",
  "MUST-9 No new runtime dependency: use the components and hooks already in the repository.",
  "MUST-10 Tests cover swipe right, swipe left, the button path, the empty deck and a failed match request.",
];

/** Extra MUST rules for a long brief: the same kind of sentence, each about a different screen detail. */
const EXTRA_MUST_SUBJECTS = [
  "the empty state", "the loading skeleton", "the profile sheet", "the filter chips", "the match inbox",
  "the shelter badge", "the age slider", "the distance label", "the report button", "the undo toast",
  "the keyboard path", "the screen reader announcements", "the image fallback", "the offline banner", "the retry timer",
  "the session cache", "the analytics event names", "the date formatting", "the currency field", "the privacy notice",
];

export function mustsFor(count: number): string[] {
  const extra = Array.from({ length: Math.max(0, count - BASE_MUSTS.length) }, (_, index) => {
    const subject = EXTRA_MUST_SUBJECTS[index % EXTRA_MUST_SUBJECTS.length];
    return `MUST-${String(BASE_MUSTS.length + index + 1)} ${subject} follows the design tokens and the copy in the discovery brief, shows its states and errors, and is covered by a test that fails when the rule is broken.`;
  });
  return [...BASE_MUSTS.slice(0, count), ...extra];
}

export const RUN_PACKET = {
  taskId: "T-042",
  goal: "Add the swipe deck to the discovery screen: load a page of profiles, render the top card, and send a match request on swipe right. Keep the existing list view working and cover the new code with tests.",
  must: BASE_MUSTS,
  should: [
    "keep the diff small and inside the discovery feature folder",
    "reuse the card component from the list view instead of writing a second one",
    "prefer one hook for the deck state over several stores",
    "name the test files after the behaviour they check",
    "leave the list view's public props unchanged",
    "record any decision you had to make in the assumptions note",
  ],
  writeScope: ["src/features/discovery/**", "tests/discovery/**"],
  tools: ["read_file", "search_files", "edit_file", "write_file", "harness.run", "kb.search", "kb.get", "harness.record_assumption"],
  checks: ["AC-1 deck renders", "AC-2 swipe right sends request", "AC-3 swipe left hides for 30 days", "AC-4 tests pass"],
  kernelRules: "No subagents. Checkpoint every tool step. Quote the must id you are working on in every edit note. Never edit files outside the write scope.",
};

/** The tools the worker is offered, with the schema sizes a real catalogue has. */
export const RUN_TOOLS: readonly ToolDefinition[] = [
  tool("read_file", "Read a file or a line range in the worktree. Returns numbered lines and the file's length.", { path: "string", start: "number", end: "number" }),
  tool("search_files", "Search the worktree with a literal or regular expression. Returns file, line and the matching text, at most two hundred hits.", { pattern: "string", glob: "string", regex: "boolean" }),
  tool("edit_file", "Replace one exact span of a file with new text. The old text must match exactly once; a non matching edit is refused and reported.", { path: "string", old: "string", new: "string" }),
  tool("write_file", "Create a new file inside the write scope, or replace a file wholesale when the brief asks for a full rewrite.", { path: "string", content: "string" }),
  tool("harness.run", "Run one plain command: a package script, node on a project file, a test runner, a type checker or a linter. It cannot install packages or change git.", { command: "string", timeoutSeconds: "number" }),
  tool("kb.search", "Search the knowledge base for owner decisions, contracts, schemas and rules. Returns identifiers, titles and a short excerpt.", { query: "string", kind: "string" }),
  tool("kb.get", "Fetch one knowledge base node by identifier, with its text and the nodes it links to.", { id: "string" }),
  tool("harness.record_assumption", "Record an implementation detail the brief leaves open, with the must it came from and the choice made.", { mustId: "string", text: "string" }),
];

function tool(name: string, description: string, properties: Record<string, string>): ToolDefinition {
  return {
    name,
    description,
    kind: "function",
    parameters: {
      type: "object",
      properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, { type }])),
      required: Object.keys(properties).slice(0, 1),
    },
  };
}

const VOCABULARY = (
  "component card deck swipe profile shelter match request pending server client storage hide record " +
  "discovery feature folder test render layout focus ring photo lazy alt text filter search store reload " +
  "error retry message network hook state empty page session import export function return value branch " +
  "string number boolean array object promise async await throw catch const let type interface module"
).split(" ");

/** A deterministic word generator: the same run text every time. */
function wordsFor(seed: number, count: number): string[] {
  let state = seed * 2654435761 + 1;
  const out: string[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    out.push(VOCABULARY[state % VOCABULARY.length]!);
  }
  return out;
}

export interface RunStep {
  readonly step: number;
  readonly toolCall: string;
  readonly resultSummary: string;
}

/** How big the step results are: a result is `minWords` plus up to `spanWords` more, varying by step. */
export interface RunShape {
  readonly name: string;
  readonly minWords: number;
  readonly spanWords: number;
  /** How many MUST rules the brief has. A long brief makes the pinned part bigger. */
  readonly musts: number;
}

/** Ordinary run: a 10-rule brief, steps that are a file excerpt, a search hit list or a check output of 140 to 260 words. */
export const ORDINARY_STEPS: RunShape = { name: "10 musts, steps 140-260 words", minWords: 140, spanWords: 121, musts: 10 };
/** Long brief: the same steps after a 30-rule brief. */
export const LONG_BRIEF_STEPS: RunShape = { name: "30 musts, steps 140-260 words", minWords: 140, spanWords: 121, musts: 30 };
/** Long brief with short steps: a 30-rule brief where each step is a one-line hit or a check summary of 40 to 90 words. */
export const LONG_BRIEF_SHORT_STEPS: RunShape = { name: "30 musts, steps 40-90 words", minWords: 40, spanWords: 51, musts: 30 };
/** A very large brief (120 rules, as a whole-app task can have) with ordinary steps: the pinned part dominates. */
export const HUGE_BRIEF_STEPS: RunShape = { name: "120 musts, steps 140-260 words", minWords: 140, spanWords: 121, musts: 120 };

export function runHistory(shape: RunShape): readonly RunStep[] {
  return Array.from({ length: RUN_STEPS }, (_, index) => {
    const step = index + 1;
    const tool = RUN_TOOLS[index % RUN_TOOLS.length]!.name;
    const size = shape.minWords + ((step * 37) % (shape.spanWords));
    return {
      step,
      toolCall: `${tool} ${JSON.stringify({ path: `src/features/discovery/part-${String(step)}.ts` })}`,
      resultSummary: wordsFor(step, size).join(" "),
    };
  });
}

/** Working memory as it stands after `completed` steps. It changes every third step and holds its shape otherwise. */
export function memoryAfter(completed: number): {
  planSteps: string[];
  doneByMustId: Record<string, string>;
  openProblems: string[];
  learnedFacts: string[];
} {
  const done: Record<string, string> = {};
  for (let index = 1; index <= Math.floor(completed / 4); index += 1) {
    done[`MUST-${String(index)}`] = `done after step ${String(index * 4)}`;
  }
  return {
    planSteps: Array.from({ length: Math.ceil(completed / 3) }, (_, index) => `phase ${String(index + 1)} of the deck`),
    doneByMustId: done,
    openProblems: completed % 6 === 5 ? ["the second page fetch has no retry yet"] : [],
    learnedFacts: completed >= 2 ? ["the api client returns a typed error for a refused request"] : [],
  };
}

/** A steer arrives before step 13 and is acknowledged before step 16: it is shown on steps 13 to 15. */
function steerFor(step: number): string | null {
  return step >= 13 && step <= 15 ? "use the shared empty state component for the no more profiles case" : null;
}

function profileView(): ContextBuildInput["profile"] {
  return {
    family: "test",
    contextWindow: 200_000,
    maxOutputTokens: 8_000,
    editFormat: "str_replace",
    supportsParallelToolCalls: true,
    supportsReasoningReplay: true,
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: 1,
    supportsPromptCaching: true,
    supportsToolCalling: true,
    smallContext: false,
  };
}

function inputFor(step: number, history: readonly RunStep[], musts: number): ContextBuildInput {
  const steer = steerFor(step);
  return {
    attemptId: `attempt-${RUN_PACKET.taskId}`,
    packet: { ...RUN_PACKET, must: mustsFor(musts) },
    profile: profileView(),
    workingMemory: memoryAfter(step - 1),
    history: history.slice(0, step - 1).map((item) => ({
      step: item.step,
      toolCall: item.toolCall,
      resultSummary: item.resultSummary,
      items: [],
    })),
    step,
    briefVersion: 1,
    contradiction: false,
    restarted: false,
    wipDiff: null,
    wipRef: null,
    steer: steer === null ? null : { id: "steer-1", notice: steer },
    budgetNudge: `Budget check: step ${String(step)} of the run. Keep every edit inside the write scope.`,
    contextOverflow: false,
  };
}

/**
 * The worker's conversation after the segmented layout: one user message per segment, in order, from the builder's
 * `segments`. One builder instance serves the whole run, as the worker does.
 */
export function segmentedCalls(shape: RunShape): string[][] {
  const builder = new LocalSixZoneContextBuilder();
  const history = runHistory(shape);
  return Array.from({ length: RUN_STEPS }, (_, index) => {
    const built = builder.buildRequest(inputFor(index + 1, history, shape.musts));
    if (built.status !== "ok") throw new Error(built.status);
    return [...built.segments];
  });
}

/** The profile the wire is built with, from the default registry (the same shape the protocols test with). */
export function profileOf(id: string): ModelProfile {
  return createDefaultModelProfileRegistry().get(id);
}

/** A ModelTurnRequest for one call. The worker's stableMessageCount is absent: every message is stable. */
export function turnRequest(input: {
  readonly profile: ModelProfile;
  readonly model: string;
  readonly route: ModelTurnRequest["route"];
  readonly messages: readonly ConversationMessage[];
  readonly call: number;
}): ModelTurnRequest {
  return {
    model: input.model,
    profile: input.profile,
    route: input.route,
    prefix: { zone1: KERNEL_RULES_TEXT, zone2: "" },
    messages: input.messages,
    tools: RUN_TOOLS,
    replayItems: [],
    reservedOutputTokens: 8_000,
    clientRequestId: `gate-${String(input.call)}`,
    idempotencyKey: `gate-${String(input.call)}`,
    maxOutputTokens: 8_000,
    store: false,
    cache: { mode: "auto", lineageKey: `${RUN_PACKET.taskId}:task` },
  };
}

/** The words the model answers with on a step: the tool call it chose. */
export function answerWords(step: number): string[] {
  return JSON.stringify({ name: RUN_TOOLS[(step - 1) % RUN_TOOLS.length]!.name, arguments: { path: `part-${String(step)}` } })
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

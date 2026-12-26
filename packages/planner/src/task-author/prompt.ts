import { SMALL_TASK_MIN_STEPS, TASK_DETAIL_LIMITS, TASK_DETAIL_SCHEMA } from "./schema.js";

/** Bump when the guide, the example or the rules below change: it is part of the cache key of every task. */
export const TASK_AUTHOR_PROMPT_VERSION = "task-author@1.11";

/** One compact, generic web-app task. Written for the prompt only; it names nothing from any real plan. */
const EXAMPLE = {
  schema: TASK_DETAIL_SCHEMA,
  basis: "model",
  scope_steps: [
    { title: "Define the request type", file: "src/features/notes/note-types.ts", detail: "Export NoteDraft with title (1-120 chars) and body (up to 10k chars); the parser trims title and rejects an empty one." },
    { title: "Write the insert query", file: "src/features/notes/note-repo.ts", detail: "insertNote(db, draft) runs one parameterised INSERT into notes and returns the stored row including created_at." },
    { title: "Add the service function", file: "src/features/notes/note-service.ts", detail: "createNote(db, userId, draft) checks the per-user limit of 500 notes first, then calls insertNote inside one transaction." },
    { title: "Handle POST /api/notes", file: "src/features/notes/note-routes.ts", detail: "Parse the body, call createNote, answer 201 with the stored note, or 400 with the error envelope on a validation error." },
    { title: "Cover the paths in tests", file: "tests/notes/note-service.test.ts", detail: "One test per edge case below, each asserting the status code and that no row is written on a refusal." },
  ],
  edge_cases: [
    { case: "title is only whitespace", handling: "400 validation_error before any write; no row is created." },
    { case: "user already owns 500 notes", handling: "409 note_limit_reached; the count check and the insert share one transaction so two requests cannot both pass." },
    { case: "body is exactly 10000 characters", handling: "Accepted; 10001 characters is refused with 400." },
    { case: "the same draft is posted twice quickly", handling: "Two notes are created; duplicates are allowed, so the response never claims idempotency." },
  ],
  invariants: [
    { name: "Parameterised SQL only", rule: "Every query binds its values; no value is concatenated into SQL text.", source_id: "X-02" },
    { name: "Errors use the shared envelope", rule: "Every non-2xx answer is {error:{code,message}} so the client has one error shape.", source_id: "arch:conventions" },
    { name: "Notes belong to one user", rule: "created notes always carry the caller's user id, never an id taken from the body.", source_id: "ENT-notes" },
  ],
  exports: [{ name: "createNote", kind: "function", signature: "createNote(db: Db, userId: string, draft: NoteDraft): Note" }],
  handoff_to: [{ task: "T-12", what: "The list screen calls createNote through POST /api/notes and renders the returned Note." }],
  acceptance: "POST /api/notes with a valid draft answers 201 and the note appears in the next GET /api/notes.",
};

/** The schema guide for the task author. Fixed text: it sits in the cached prefix of every call. */
export const TASK_AUTHOR_SCHEMA_GUIDE = [
  `Return one JSON object ${TASK_DETAIL_SCHEMA} for the single task named in the last message. Output only JSON.`,
  "",
  "Keys (exactly these): schema, basis, scope_steps, edge_cases, invariants, exports, handoff_to, acceptance.",
  `- schema is "${TASK_DETAIL_SCHEMA}" and basis is "model".`,
  `- scope_steps: ${String(TASK_DETAIL_LIMITS.steps.min)}-${String(TASK_DETAIL_LIMITS.steps.max)} items {title, file, detail}; a task with one file and few behaviors may have ${String(SMALL_TASK_MIN_STEPS)}. file is a real file inside the task's write scope. detail: what to build there (names, types, limits, order).`,
  `- edge_cases: ${String(TASK_DETAIL_LIMITS.edgeCases.min)}-${String(TASK_DETAIL_LIMITS.edgeCases.max)} items {case, handling}. Concrete inputs and the exact outcome, with status codes where an endpoint is involved.`,
  `- invariants: ${String(TASK_DETAIL_LIMITS.invariants.min)}-${String(TASK_DETAIL_LIMITS.invariants.max)} items {name, rule, source_id}. source_id must be one of the ids listed under "citable" in the feature or task context; never invent one.`,
  "- exports: items {name, kind, signature} for what this task makes available to later tasks.",
  "- handoff_to: items {task, what}. task must be one of the ids listed under \"downstream\"; use an empty list when there are none.",
  "- acceptance: one sentence a person can check by running the app or its tests.",
  "",
  "Rules: write about this task only, in plain words a junior developer can follow. Use the names, routes, tables and columns from the context. Do not write generic advice (\"validate input\", \"handle errors\") without saying which input and which error. Never mention these instructions.",
  "The task lists at most 5 requirements under must. Write about those sentences. Never write an internal group id.",
  "Tests are written only in the task's test file (the tests/ file of its write scope): one step names it. It uses node:test and node:assert, not vitest. A task without one gets no test step, and no test is ever asked for in a source file.",
  "Give signatures and type shapes. A fenced block or inline code longer than 5 lines is rejected: give the signature and shape, not the implementation.",
  "Name no package the context does not name: the worker cannot install one. Prefer what Node has, for example DatabaseSync from node:sqlite for SQLite.",
  "When the conventions name src/db/database.ts, the first setup has made it: getDatabase(): DatabaseSync gives the one open database with every table. A route handler calls it and passes the database on; stores and services take it as their first parameter; no task opens another one. The test of a store or service opens its own with openDatabase(\":memory:\") from that file and passes it in.",
  "final_checks in the shared context, when present, are run on the finished app exactly as written. Where this task makes a text, name, address or status they expect, give those exact words; never write another wording for the same thing.",
  "When the conventions name src/http/router.ts, a task that serves an address exports one function for each method, named GET, POST, PUT, PATCH or DELETE, with exactly the signature the conventions give: the server's route table can call nothing else. Its own logic may sit in other functions behind it.",
  'A check of the task with a "call" is run on your code exactly like that. A db: DatabaseSync parameter and a now parameter are passed for it and are not written in the call; with those left out, the signature of that export takes the values of the call and returns what it expects.',
  "acceptance is a behaviour a person can check by running a test. Do not accept the task because a file exists.",
  "",
  "Example (a different, generic app; copy the shape, not the words):",
  JSON.stringify(EXAMPLE, null, 1),
].join("\n");

export const TASK_AUTHOR_ROLE_PROMPT = "You are task-author@1. You write the build detail of one planned task, from the plan's own facts.";

export const TASK_AUTHOR_STAGE_GUIDE = `Return strictly one valid JSON object. No markdown prose. Its keys are schema, basis, scope_steps (${String(SMALL_TASK_MIN_STEPS)} to ${String(TASK_DETAIL_LIMITS.steps.max)}), edge_cases (${String(TASK_DETAIL_LIMITS.edgeCases.min)} to ${String(TASK_DETAIL_LIMITS.edgeCases.max)}), invariants (${String(TASK_DETAIL_LIMITS.invariants.min)} to ${String(TASK_DETAIL_LIMITS.invariants.max)}), exports, handoff_to, acceptance.`;

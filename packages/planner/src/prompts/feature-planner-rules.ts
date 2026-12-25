/**
 * Sentences the feature-planner prompt must contain, one per in-call FeaturePlanError code.
 * The daemon schema guide appends `FEATURE_PLANNER_RULES_TEXT`.
 */
export const FEATURE_PLANNER_ERROR_LINES: readonly { readonly code: string; readonly sentence: string }[] = [
  { code: "route_file_missing", sentence: "Every route in requiredRouteFiles needs a task whose files include that route's file, a thin adapter that calls this feature's code." },
  { code: "screen_missing", sentence: "Every page in input.architectureContext.screens is built by a leaf or wiring task that writes a component file (.tsx) under the feature root, uses the endpoints the page calls, and has wiring_needs with kind route and that page's address." },
  { code: "screen_not_tried", sentence: "The journey opens every page in input.architectureContext.screens with goto, uses it and expects what it shows." },
  { code: "entity_not_stored", sentence: "Every entity in input.entities is in the entity_ids of a task whose code reads and writes its table in the app's database. Endpoints use that code, so what a person saves is still there after a restart." },
  { code: "check_expected_prose", sentence: "example.expected is a value or shape, never a sentence of prose." },
  { code: "missing_integration_slot", sentence: "The plan has one feature_integration task in slot 096, and that task's checks include the journey check." },
  { code: "missing_visible_check", sentence: "Every requirement has a visible check on a task that lists it: a route, a page, or a name that task exports." },
  { code: "uncovered_requirement", sentence: "Every supplied requirement id appears in some leaf task's requirements." },
  { code: "dangling_node", sentence: "depends_on, requirements, contract_ids, and entity_ids cite only ids that exist in this plan." },
  { code: "invalid_model_output", sentence: "The object matches the closed schema: known keys, string example fields, and one to six behaviors." },
  { code: "invalid_id", sentence: "Every id is a canonical node id, non-empty and without spaces." },
  { code: "closed_tag", sentence: "touches uses only the closed tag vocabulary, and a task that names an entity copies that entity's tags." },
  { code: "held_back_in_planner", sentence: "Feature-planner checks are visible; held-back checks belong to oracle-author." },
  { code: "oversized_task", sentence: "Each task's files list is 1 to 5 concrete paths, and write_scope names those same files." },
  { code: "write_scope_overlap", sentence: "No two tasks, including feature_integration, share a file." },
  { code: "phase0_owned_file", sentence: "Do not write db/ schema or migrations; Phase 0 owns those files and makes every table of the plan, and src/db/database.ts with getDatabase(), the one open database: plan no task for opening it. Only when input.architectureContext.databaseExists is true is Phase 0 over: then the one task that needs a new table or column adds it to db/schema.sql, and its code adds it to a data file that already has data in it before the first use, so nobody loses what they saved." },
  { code: "file_outside_feature_root", sentence: "Move the file under featureRoot or tests/<slug>/; a Next.js App Router page or route file is the other allowed place." },
  { code: "check_route_not_owned", sentence: "A check of kind api calls only an owned or consumed endpoint." },
  { code: "check_field_not_in_response", sentence: "An assertion reads only response fields named on that endpoint's response type." },
  { code: "response_field", sentence: "Do not read a response field the contract does not declare." },
  { code: "weak_visible_check", sentence: "example.assertion contains a concrete expect(...) or assert(...) call and is not a tautology." },
];

const ROUTE_BLOCK = [
  "Required route files",
  "input.architectureContext.requiredRouteFiles lists each route and the file a task must write. Every listed file must be in exactly one task's files and write_scope. The file is a thin adapter: a page renders the feature component; a route handler parses input, calls the feature service, and returns the envelope. The logic lives in the feature root. ",
  "An empty list means this app has no such files: then every file of every task, API handlers and pages too, is under input.architectureContext.featureRoot or tests/<slug>/, never under src/app/. A page or handler is registered through wiring_needs.",
  "Example for a listed file (only when requiredRouteFiles names it): a page task has files [\"src/app/login/page.tsx\"] and the page renders the feature's LoginForm. A route task has files [\"src/app/api/orders/[id]/route.ts\"] for route /api/orders/:id; the handler parses input, calls the feature service, and returns the envelope. A :id segment is written [id], the same spelling nextRouteFile uses.",
  "example.expected is a value or shape (`{ ok: true, orderId: string }`, `200`, `[]`, `throws BudgetError`), never a sentence.",
  "A repair may return a patch instead of a full plan: { \"addTasks\": [], \"changeTasks\": [], \"removeTaskIds\": [], \"reasons\": [] }.",
  "Example patch: { \"addTasks\": [{ \"id\": \"login-page\", \"files\": [\"<featureRoot>/ui/login-page.tsx\"], \"goal\": \"Render the login page with this feature's LoginForm.\" }], \"changeTasks\": [], \"removeTaskIds\": [], \"reasons\": [\"Add the /login page.\"] }",
].join("\n");

export const FEATURE_PLANNER_RULES_TEXT = [
  ROUTE_BLOCK,
  ...FEATURE_PLANNER_ERROR_LINES.map((line) => `${line.code}: ${line.sentence}`),
].join("\n");

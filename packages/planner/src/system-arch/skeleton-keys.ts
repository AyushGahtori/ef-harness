import { passwordRecoveryViolations, RECOVERS_PASSWORD } from "./password-recovery.js";
import { type ArchitectureViolation, type MissingKeyCode, type SystemSkeleton, violation } from "./types.js";

/** The WP14 keys a new plan must carry. The key names are the architect's JSON keys. */
export type ArchitectKey = "product" | "quality_targets" | "screens" | "operations" | "open_questions";

export interface MissingKey {
  readonly key: ArchitectKey;
  readonly code: MissingKeyCode;
  readonly label: string;
}

/**
 * Keys the architect left out of a skeleton, or left empty. Old drafts parse without them, so this is
 * checked on the synthesizer path only: a missing key is repairable, and a run is never failed on it.
 */
export function missingKeys(skeleton: SystemSkeleton): MissingKey[] {
  const missing: MissingKey[] = [];
  if (skeleton.product === undefined || skeleton.product.non_goals.length === 0) {
    missing.push({ key: "product", code: "missing_product", label: "product brief (problem, users and non-goals)" });
  }
  if (skeleton.quality_targets === undefined || skeleton.quality_targets.length === 0) {
    missing.push({ key: "quality_targets", code: "missing_quality_targets", label: "quality targets" });
  }
  if (skeleton.screens === undefined || skeleton.screens.length === 0) {
    missing.push({ key: "screens", code: "missing_screens", label: "screens" });
  }
  if (skeleton.operations === undefined || skeleton.operations.environments.length === 0) {
    missing.push({ key: "operations", code: "missing_operations", label: "operations (environments, deploy, logging, backup, rollback)" });
  }
  if (skeleton.open_questions === undefined || skeleton.open_questions.length === 0) {
    missing.push({ key: "open_questions", code: "missing_open_questions", label: "open questions" });
  }
  return missing;
}

/** Repairable violations for the WP14 keys, plus every screen `calls` entry that is not a contract id. */
export function skeletonKeyViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const missing = missingKeys(skeleton).map((item) =>
    violation(item.code, `The ${item.label} are missing; add them to the skeleton.`, [item.key]),
  );
  const contractIds = new Set(skeleton.contracts.map((contract) => contract.id));
  const calls = (skeleton.screens ?? []).flatMap((screen) =>
    screen.calls
      .filter((call) => !contractIds.has(call))
      .map((call) =>
        violation("screen_call_unresolved", `Screen ${screen.route} calls ${call}, which is not a contract id; name a contract the screen really uses.`, [
          screen.route,
          call,
        ]),
      ),
  );
  return [...missing, ...calls, ...accountViolations(skeleton), ...signInViolations(skeleton), ...passwordRecoveryViolations(skeleton), ...firstRowViolations(skeleton), ...methodViolations(skeleton), ...statusViolations(skeleton), ...onceViolations(skeleton), ...limitViolations(skeleton)];
}

const SIGN_IN_PAGE = /^\/(?:[\w-]+\/)?(?:log-?in|sign-?in)$/i;
const MAKES_ACCOUNT = /sign-?up|register|set-?up|invit|first (?:visit|start|run)|(?:creat|set|choos)\w* (?:\w+ ){0,3}(?:account|password)/i;

/** A password page nobody can ever get past: no screen, endpoint or setting says how the first account comes to exist. */
function accountViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const page = (skeleton.screens ?? []).find((screen) => SIGN_IN_PAGE.test(screen.route));
  if (page === undefined || !/password/i.test(JSON.stringify([skeleton.auth, page]))) return [];
  // "Set a new password" on the way back in makes no account.
  const others = (items: readonly unknown[]): unknown[] => items.filter((item) => !RECOVERS_PASSWORD.test(JSON.stringify(item)));
  const made = MAKES_ACCOUNT.test(JSON.stringify([others(skeleton.screens ?? []), others(skeleton.contracts), others(skeleton.routes)]));
  if (made || skeleton.env_manifest.some((item) => /PASSWORD/i.test(item.name))) return [];
  return [
    violation(
      "account_never_created",
      `${page.route} asks for a password, but nothing creates the first account, so nobody can ever sign in. Add the way it comes to exist: a sign-up screen with its contract, or for a single owner a set-up screen and contract that set the password on the first visit and refuse once one exists.`,
      [page.route],
    ),
  ];
}

const SIGN_IN_ROUTE = /\/(?:log-?in|sign-?in|sessions?)$/i;
const STATELESS = /\b(?:jwt|stateless|signed (?:\w+ ){0,2}(?:cookie|token)|nothing is stored|no session (?:table|store))/i;
const GUARDED = /\b40[13]\b|signed[- ]in|sign-?in required|(?:valid|live) session|authenticated|authori[sz]/i;

/** A sign-in with nowhere to keep who is signed in, or with nothing that turns a stranger away. */
function signInViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const signIns = skeleton.contracts.filter((contract) => contract.method?.toUpperCase() === "POST" && SIGN_IN_ROUTE.test(contract.route ?? ""));
  if (signIns.length === 0) return [];
  const found: ArchitectureViolation[] = [];
  const ids = signIns.map((contract) => contract.id);
  const kept = skeleton.entities.some((entity) => /session/i.test(`${entity.id} ${entity.table}`) || entity.fields.some((field) => /session|token/i.test(field.name)));
  if (!kept && !STATELESS.test(skeleton.auth.session)) {
    found.push(
      violation(
        "session_not_kept",
        `${signIns[0]!.route ?? ""} signs a person in, but nothing keeps the session. Add a sessions table (id, the account it belongs to, expires_at) with an owning feature, or say in auth.session that the cookie is signed and nothing is stored, and how signing out ends it.`,
        ids,
      ),
    );
  }
  const others = skeleton.contracts.filter((contract) => !ids.includes(contract.id) && /^(?:POST|PUT|PATCH|DELETE)$/i.test(contract.method ?? ""));
  const guarded =
    others.some((contract) => (contract.statuses ?? []).some((status) => status.code === 401 || status.code === 403)) ||
    GUARDED.test(JSON.stringify([skeleton.rules, skeleton.conventions]));
  if (others.length > 0 && !guarded) {
    found.push(
      violation(
        "protected_routes_unchecked",
        `There is a sign-in, but no route says it refuses a person who is not signed in. Add status 401 (and 403 where a role matters) to the statuses of each contract that needs a session: ${others.map((contract) => contract.id).join(", ")}.`,
        others.map((contract) => contract.id),
      ),
    );
  }
  return found;
}

/** Written on the way by signing in or by EF's own bookkeeping, never picked from a list by a person. */
const KEPT_ON_THE_WAY = /session|token|attempt|idempot|processed|log(?:s|_|$)/i;
const ONLY_SIGNS_IN = /\/(?:log-?in|sign-?(?:in|out)|log-?out|sessions?|(?:first|reset|change|set)-?password|password(?:-?\w+)?)$/i;
const lastWord = (route: string): string => pathKey(route.replace(/\?.*$/, "")).split("/").filter((part) => part !== ":p").at(-1)?.replace(/-/g, "_").toLowerCase() ?? "";
const stem = (name: string): string => name.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");

/**
 * A table nothing ever fills: the page shows an empty list for good, or nobody can sign in. The design says of each table
 * how its first row comes to exist, and it must be a contract that writes, or rows the first start saves.
 */
function firstRowViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const writes = skeleton.contracts.filter((contract) => /^(?:POST|PUT|PATCH)$/i.test(contract.method ?? ""));
  const empty = skeleton.entities.filter((entity) => {
    if (KEPT_ON_THE_WAY.test(entity.table)) return false;
    const said = entity.first_row ?? "";
    if (/^start\b/i.test(said)) return said.replace(/^start\W*/i, "").trim() === "";
    const named = writes.find((contract) => contract.id === said || contract.id === `contract:${said}`);
    if (named !== undefined) return ONLY_SIGNS_IN.test(named.route ?? "") && /account|user|staff|member|owner|person|people/i.test(entity.table) && entity.fields.some((field) => /password/i.test(field.name) && field.nullable);
    // Nothing is said: a POST on the same thing is clear enough.
    return said !== "" || !writes.some((contract) => contract.method?.toUpperCase() === "POST" && stem(lastWord(contract.route ?? "")) === stem(entity.table));
  });
  if (empty.length === 0) return [];
  return [
    violation(
      "first_row_missing",
      `Nothing says how the first row of ${empty.map((entity) => entity.table).join(", ")} comes to exist, so a list may stay empty for good and nobody can pick from it or sign in. Give each of these entities "first_row": the id of the POST or PUT contract that adds the row, or "start: " and the exact rows the app saves at its first start when the table is empty. For what the people of this app name or change themselves (staff, items, rooms) add a contract and a place on a screen where the one who manages it adds, renames and hides them. Setting a password does not create an account.`,
      empty.map((entity) => entity.id),
    ),
  ];
}

const NAMED_ROUTE = /\b(GET|POST|PUT|PATCH|DELETE) (\/[\w\-./:{}]*[\w}])/g;
const pathKey = (path: string): string => path.replace(/:[A-Za-z_]\w*|\{[^}]+\}/g, ":p").replace(/\/+$/, "");

/** A route written with one method in its contract and another one somewhere else in the design. */
function methodViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const methods = new Map<string, Set<string>>();
  for (const contract of skeleton.contracts) {
    if (contract.method === undefined || contract.route === undefined) continue;
    const key = pathKey(contract.route);
    methods.set(key, (methods.get(key) ?? new Set()).add(contract.method.toUpperCase()));
  }
  const places: readonly (readonly [string, unknown])[] = [
    ["rules", skeleton.rules],
    ["conventions", skeleton.conventions],
    ["flows", skeleton.flows ?? []],
    ["screens", skeleton.screens ?? []],
    ["routes", skeleton.routes],
  ];
  const found = new Map<string, ArchitectureViolation>();
  for (const [place, value] of places) {
    for (const [, method, path] of JSON.stringify(value).matchAll(NAMED_ROUTE)) {
      const known = methods.get(pathKey(path!));
      if (known === undefined || known.has(method!)) continue;
      const said = `${method!} ${path!}`;
      found.set(said, violation("route_method_disagrees", `${place} says ${said}, but the contract for ${path!} is ${[...known].join(" and ")}. Use one method in both places, or add the missing contract.`, [said]));
    }
  }
  return [...found.values()];
}

/** Every text of the design, one by one, with the part it is in. */
function textsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(textsOf) : [];
}

/** A rule, flow or screen that promises another success or error status for a route than its contract lists. */
function statusViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const codes = new Map<string, Set<number>>();
  for (const contract of skeleton.contracts) {
    if (contract.method === undefined || contract.route === undefined || !contract.statuses?.length) continue;
    codes.set(`${contract.method.toUpperCase()} ${pathKey(contract.route)}`, new Set(contract.statuses.map((status) => status.code)));
  }
  const found = new Map<string, ArchitectureViolation>();
  for (const text of textsOf([skeleton.rules, skeleton.conventions, skeleton.flows ?? [], skeleton.screens ?? []])) {
    // One sentence names one route's answers; a sentence with two routes is left alone.
    for (const sentence of text.split(/(?<=[.;])\s+/)) {
      const routes = [...sentence.matchAll(NAMED_ROUTE)];
      if (routes.length !== 1) continue;
      const [, method, path] = routes[0]!;
      const known = codes.get(`${method!} ${pathKey(path!)}`);
      if (known === undefined) continue;
      for (const [, code] of sentence.replace(routes[0]![0], "").matchAll(/\b(?:answers?|returns?|responds?(?: with)?|status|with|gets?|sends?)\s+(?:a |an )?([1-5]\d\d)\b/gi)) {
        if (known.has(Number(code))) continue;
        const said = `${method!} ${path!} ${code!}`;
        found.set(said, violation("route_status_disagrees", `The design says ${method!} ${path!} answers ${code!}, but its contract lists ${[...known].join(", ")}. Add ${code!} to the contract's statuses or use one of them.`, [said]));
      }
    }
  }
  return [...found.values()];
}

const ONCE_KEY = /idempotency.?key/i;
const KEY_COLUMN = /idempot|dedup|(?:request|client|attempt|submission)_?(?:id|key|token|ref)/i;

/** A contract that answers a repeated request the same way needs the key kept in a table, or a restart forgets it. */
function onceViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const keeps = (entity: SystemSkeleton["entities"][number]): boolean =>
    /idempot|processed/i.test(entity.table) ||
    entity.fields.some(
      (field) =>
        KEY_COLUMN.test(field.name) &&
        (field.unique === true ||
          (entity.indexes ?? []).some((index) => index.unique === true && index.columns.includes(field.name)) ||
          (entity.unique_together ?? []).some((columns) => columns.includes(field.name))),
    );
  return skeleton.contracts
    .filter((contract) => ONCE_KEY.test(JSON.stringify(contract)))
    .filter((contract) => !skeleton.entities.some((entity) => (entity.owner === contract.producer || /idempot|processed/i.test(entity.table)) && keeps(entity)))
    .map((contract) =>
      violation(
        "idempotency_not_stored",
        `${contract.id} takes an idempotency key, but no table of ${contract.producer} stores it as unique, so a repeat after a restart is done twice. Add a column "idempotency_key" (nullable, unique) to the table it writes, or a processed_requests table with a unique key.`,
        [contract.id],
      ),
    );
}

const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
/** Columns a person does not write free text into, or whose form sets the length. */
const NOT_TYPED = /(?:^|_)(?:id|at|date|time|hash|salt|token|key|password|email|url|status|kind|type|state|role|number|code|currency|locale)$/i;

/** Text a person types in has its longest length written once, in the column; else every task makes up its own. */
function limitViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const found = new Set<string>();
  for (const contract of skeleton.contracts) {
    if (!/^(?:POST|PUT|PATCH)$/i.test(contract.method ?? "")) continue;
    const sent = new Set([...(contract.request_type ?? "").matchAll(/(\w+)\??\s*:\s*string\b/g)].map((match) => snake(match[1]!)));
    for (const entity of skeleton.entities.filter((item) => item.owner === contract.producer)) {
      for (const field of entity.fields) {
        const name = snake(field.name);
        // `name` in a request fills `customer_name` too.
        const taken = [...sent].some((one) => name === one || name.endsWith(`_${one}`) || one.endsWith(`_${name}`));
        if (!taken || !/text|char|string/i.test(field.type) || field.enum || field.references || field.max_length !== undefined || NOT_TYPED.test(name)) continue;
        found.add(`${entity.table}.${field.name}`);
      }
    }
  }
  if (found.size === 0) return [];
  return [violation("field_limit_missing", `A person types into ${[...found].join(", ")}, and no column says how long it may be. Add "max_length" to each.`, [...found])];
}

/** True for the codes a run is never failed on: the architect may still omit them after repair. */
export function isSoftKeyCode(code: string): boolean {
  return code === "idempotency_not_stored" || code === "field_limit_missing" || code === "route_status_disagrees" || code === "session_not_kept" || code === "first_row_missing" || code === "protected_routes_unchecked" || code === "protected_read_open" || code === "route_method_disagrees" || code === "account_never_created" || code === "password_recovery_missing" || code === "pages_unreachable" || code === "unasked_by_itself" || code === "feature_too_small" || code === "decision_unweighed" || code === "risk_missing" || code === "missing_product" || code === "missing_quality_targets" || code === "missing_screens" || code === "missing_operations" || code === "missing_open_questions";
}

// The measures. Each returns { id, title, value, offenders, toRead, note }. `value` is null when nothing could be
// checked, and is then printed as "not checked": a 0 always means that something was looked at and nothing was found.

// The same comparison the planner makes. Older Node cannot read the source; then the build is used.
const fit = await import("../../packages/planner/src/task-author/check-fit.ts").catch(() => import("../../packages/planner/dist/task-author/check-fit.js"));

const result = (id, title, offenders, extra = {}) => ({ id, title, value: offenders.length, offenders, toRead: [], note: "", ...extra });
const skipped = (id, title, note) => ({ id, title, value: null, offenders: [], toRead: [], note });
const at = (where, text) => ({ where, text: String(text).replace(/\s+/g, " ").trim().slice(0, 200) });
const lines = (files, filter = () => true) =>
  Object.entries(files)
    .filter(([name]) => filter(name))
    .flatMap(([name, text]) => text.split("\n").map((line, index) => ({ file: name, n: index + 1, line })));
const clip = (line, pattern) => {
  const found = pattern.exec(line);
  return found ? line.slice(Math.max(0, found.index - 60), found.index + 140) : line;
};
const kebab = (value) => value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

// ---- 1. explicit answers of the owner ----------------------------------------------------------------------------

/** The owner's explicit answers: DECISIONS.md, and the database for what the file does not hold. */
export function explicitAnswers(plan) {
  const out = [...(plan.files["DECISIONS.md"] ?? "").matchAll(/^\| (.+?) \| (.+?) \| explicit \|$/gm)].map((m) => ({ id: m[1], text: m[2] }));
  for (const node of plan.db?.nodes ?? []) {
    if (node.kind === "decision" && node.fields.basis === "explicit" && !out.some((one) => one.id === node.title)) out.push({ id: node.title, text: node.text });
  }
  return out.filter((one) => !/^not_applicable/.test(one.text));
}

/**
 * Only contradictions code can be sure of. Each check switches on when an answer says the thing in so many words, and
 * looks for statements that cannot be true then.
 */
const CHECKS = [
  {
    id: "customers have no account",
    when: /(customers?\b[^.]*\b(no|without|not need|don't need)\b[^.]*\b(account|sign[- ]?in|log ?in|password))|(\b(no|without) customer accounts?)/i,
    bad: [
      /signed[- ]in (customer|user)s?\b/i,
      /authenticated customer/i,
      /ea\|authenticated\|/,
      /ea\|unauthenticated\|\w+\|(create|read) => deny/,
      /customer (role|accounts?) (lets?|may|can)\b/i,
    ],
    // "no signed-in customer exists" says the right thing.
    good: /\b(no|never|not)\b[^.]{0,25}(signed[- ]in|authenticated) (customer|user)/i,
  },
  {
    id: "customers cannot change or cancel an order",
    when: /customers? (can(not|'t)|may not) (change|edit|cancel)|they cannot change it/i,
    bad: [/customer( role)?\b[^.|]{0,40}\b(may|can|is allowed( to)?|lets? [^.]{0,20})\s[^.]{0,30}\b(update|delete|change|cancel)\b/i, /ea\|authenticated\|\w+\|(update|delete) => allow/],
    good: /\b(cannot|never|not|no)\b[^.]{0,20}\b(update|delete|change|cancel)|call the owner|calls? (the owner|me)/i,
  },
  {
    id: "no online payment",
    when: /no online payment|no_payments|pay in the shop/i,
    bad: [/\/api\/[\w/{}-]*(pay|checkout|refund|stripe)/i, /CREATE TABLE[^(]*(payment|charge|refund|invoice)/i, /^#+ Payments?\b|^Payment routes/i],
    good: /no (online )?payment/i,
  },
  {
    id: "no outbound messages",
    when: /no messages|no outbound (messages|email)|sends? no messages/i,
    bad: [
      /\/api\/[\w/{}-]*(email|sms|notif)/i,
      /CREATE TABLE[^(]*(notification|email_queue|outbox)/i,
      // Not "send the email and password": that asks a person for a field, it mails nothing.
      /\b(send|sends|sending) (an? |the )?(e-?mail(?!\s*(and|or|,|address|field|as json))|sms|text message|notification)/i,
    ],
    good: /\b(no|never|not|without)\b[^.]{0,30}(e-?mail|sms|message|notification)/i,
  },
  {
    id: "no limit per pickup time",
    when: /no limit/i,
    bad: [/SLOT_FULL|slot (is )?full|max(imum)? (number of )?orders per|capacity (limit|check)/i],
    good: /\b(no|never|not|without)\b[^.]{0,30}(limit|capacity|full)/i,
  },
];

export function contradictions(plan) {
  const title = "Explicit answers of the owner contradicted";
  const answers = explicitAnswers(plan);
  if (answers.length === 0) return skipped("contradictions", title, "no explicit answers found");
  const active = CHECKS.filter((check) => answers.some((answer) => check.when.test(`${answer.id} ${answer.text}`)));
  const offenders = [];
  const all = lines(plan.files, (name) => name !== "DECISIONS.md");
  for (const check of active) {
    // One offender per claim, with every place that makes it: a rule copied into twenty task files is one mistake.
    const claims = new Map();
    const seen = new Set();
    for (const { file, n, line } of all) {
      // A JSON file holds a whole text on one line, so each sentence is judged by itself.
      for (const part of line.split(/(?<=[.!?])\s+|",\s*"|\\n/)) {
        const hit = check.bad.find((pattern) => pattern.test(part));
        if (!hit || check.good.test(part)) continue;
        const key = `${file}|${part.trim()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const claim = claims.get(hit) ?? claims.set(hit, { places: [], text: clip(part, hit) }).get(hit);
        claim.places.push(`${file}:${n}`);
      }
    }
    for (const { places, text } of claims.values()) {
      offenders.push({ ...at(`[${check.id}] ${places.length} place(s), first ${places[0]}`, text), places });
    }
  }
  const unjudged = answers.filter((answer) => !active.some((check) => check.when.test(`${answer.id} ${answer.text}`)));
  const extra = {
    toRead: unjudged.map((answer) => at(answer.id, answer.text)),
    note: `code checks run: ${active.map((check) => check.id).join("; ") || "none"}. Answers under "to read" are not judged.`,
  };
  if (active.length === 0) return { ...skipped("contradictions", title, extra.note), toRead: extra.toRead };
  return result("contradictions", title, offenders, extra);
}

// ---- 2. machine text ---------------------------------------------------------------------------------------------

const MACHINE = new RegExp(
  [
    String.raw`\b(ALL|WHEN) [\w.]+\|`,
    String.raw`\bea[|/]`,
    String.raw`\bM(0\d|1\d)\b`,
    String.raw`\bLEAFGROUP\b`,
    String.raw`\bentity\.[a-z_]+`,
    String.raw`\bcell:M\d`,
    // "audit.history is no_history", or a whole text that is one token: "no_input_to_reject".
    String.raw`^[a-z]+(\.[a-z_]+)+ is \w`,
    String.raw`^[a-z]+(_[a-z]+)+$`,
    // Edge cases written from a template about the setup task itself: "when P0.6 runs".
    String.raw`\b(when|in) \x60?P0\.\d\x60?( runs\b|\W|$)|\bP0\.\d (is retried|receives)\b`,
  ].join("|"),
);

export function machineText(plan) {
  const offenders = [];
  for (const file of Object.keys(plan.files)) {
    const found = lines({ [file]: plan.files[file] }).filter(({ line }) => MACHINE.test(line));
    if (found.length > 0) offenders.push({ ...at(`${file} (${found.length} lines, first at ${found[0].n})`, clip(found[0].line, MACHINE)), count: found.length });
  }
  const value = offenders.reduce((sum, one) => sum + one.count, 0);
  return result("machine_text_files", "Lines of machine text in the plan files", offenders, { value });
}

export function machineRequirements(plan) {
  const title = "Requirements written as machine text";
  const fromFiles = plan.features.flatMap((feature) => feature.groups.flatMap((group) => (group.members ?? []).map((m) => ({ id: m.id, text: m.text ?? "", where: feature.file }))));
  const fromDb = (plan.db?.nodes ?? []).filter((node) => node.kind === "spec_item").map((node) => ({ id: node.id, text: node.text, where: "state.db" }));
  const all = new Map([...fromDb, ...fromFiles].map((one) => [one.id, one]));
  if (all.size === 0) return skipped("machine_text_requirements", title, "no requirements found");
  const offenders = [...all.values()].filter((one) => MACHINE.test(one.text)).map((one) => at(`${one.where} ${one.id}`, one.text));
  return result("machine_text_requirements", title, offenders, { note: `of ${all.size} requirement records` });
}

// ---- 3. features nobody uses, 4. empty tasks ----------------------------------------------------------------------

const pagesOf = (plan) => {
  const wiring = (plan.snapshot?.wiringNeeds ?? []).filter((need) => need.kind === "route").map((need) => ({ path: need.path, feature: need.featureId, files: need.files ?? [] }));
  const named = (plan.db?.nodes ?? []).filter((node) => node.kind === "feature").flatMap((node) => (node.fields.names ?? []).filter((n) => n.kind === "page_route").map((n) => ({ path: n.value, feature: node.id, files: [] })));
  // An API route is wired like a page, but nobody opens it.
  return [...wiring, ...named.filter((page) => !wiring.some((w) => w.path === page.path))].filter((page) => !/^\/api(\/|$)/.test(page.path));
};

export function idleFeatures(plan) {
  const title = "Features that serve nothing a person does";
  if (plan.features.length === 0) return skipped("idle_features", title, "no feature files");
  if (plan.product) {
    const wanted = new Set(plan.product.capabilities.filter((c) => c.priority === "must" || c.priority === "should").map((c) => c.id));
    const idle = plan.features.filter((f) => !f.tasks.some((t) => citedBy(t).some((id) => wanted.has(id))));
    return result("idle_features", title, idle.map((f) => at(f.file, `${f.id}: no task cites a capability of version 1`)), { note: "judged by the product plan's capabilities" });
  }
  const pages = pagesOf(plan);
  if (pages.length === 0) return skipped("idle_features", title, "the plan has no pages, so use by a person cannot be told from the files");
  const idle = plan.features.filter((feature) => {
    if (pages.some((page) => page.feature === feature.id)) return false;
    // A feature without a page still serves a person when another feature's page calls one of its routes.
    const routes = plan.contracts.filter((c) => c.feature === feature.id).map((c) => c.path);
    const pageTasks = plan.features.filter((f) => f.id !== feature.id).flatMap((f) => f.tasks).filter((t) => /-page$/.test(t.id));
    return !pageTasks.some((task) => routes.some((route) => JSON.stringify(task).includes(route)));
  });
  return result("idle_features", title, idle.map((f) => at(f.file, `${f.id}: no page of its own and no page calls it`)), { note: "judged by pages (no product plan)" });
}

export function emptyTasks(plan) {
  const title = "Tasks that only return constants or re-export";
  const tasks = plan.features.flatMap((feature) => feature.tasks.map((task) => ({ ...task, file: feature.file })));
  if (tasks.length === 0) return skipped("empty_tasks", title, "no feature files");
  const offenders = tasks.flatMap((task) => {
    const said = [task.goal, ...(task.behaviors ?? [])].join(" ");
    if (/\bindex (file|re-?exports|exports)\b|^(Expose|Re-export)\b/i.test(said) && (task.behaviors ?? []).every((b) => /index|export|holds no logic/i.test(b))) return [at(`${task.file} ${task.id}`, `re-export: ${task.goal}`)];
    if (/\breturns? (the )?(settled|fixed|constant|static|hard[- ]?coded)|\bconstant (object|value)/i.test(task.goal)) return [at(`${task.file} ${task.id}`, `constants: ${task.goal}`)];
    // Every check calls it with nothing, and the task says the answer never changes (or is a "contract" with nothing in it).
    const calls = (task.checks ?? []).flatMap((check) => (check.example ? [String(check.example.input).trim()] : []));
    if (calls.length > 0 && calls.every((input) => input === "[]" || input === "{}") && /\balways\b|\bconstant\b|\bloopback\b|\bimplement\b.*\bcontract\b/i.test(said)) return [at(`${task.file} ${task.id}`, `constants: ${task.goal}`)];
    return [];
  });
  return result("empty_tasks", title, offenders, { note: `of ${tasks.length} feature tasks` });
}

// ---- 5. open questions, 6. missing data ---------------------------------------------------------------------------

export function openQuestions(plan) {
  const title = "Open questions that a contract, table or task depends on";
  const sections = Object.entries(plan.files).flatMap(([file, text]) =>
    [...text.matchAll(/^## Open questions[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)].map((m) => ({ file, body: m[1] })),
  );
  if (sections.length === 0) return skipped("open_questions", title, "no file has an open questions section");
  const built = new RegExp(
    [
      ...Object.keys(plan.tables).map((name) => `\\b${name.replace(/s$/, "").replace(/_/g, "[_ ]")}s?\\b`),
      ...plan.contracts.map((c) => c.path.replace(/[{}]/g, "\\$&")),
      "\\b(route|table|column|contract|cookie|token|GET|POST|PUT|DELETE)\\b",
      "before [^.]* (is|are) built",
    ].join("|"),
    "i",
  );
  const items = sections.flatMap(({ file, body }) =>
    body.split("\n").filter((line) => /^(\d+\.|-) /.test(line) && !/\bnot in scope\b/i.test(line)).map((line) => ({ file, text: line.replace(/^(\d+\.|-) /, "") })),
  );
  return result("open_questions", title, items.filter((i) => built.test(i.text)).map((i) => at(i.file, i.text)), {
    toRead: items.filter((i) => !built.test(i.text)).map((i) => at(i.file, i.text)),
    note: "one question said in two files counts twice",
  });
}

/** `name: type` pairs of a TypeScript-like shape, without the names that only hold other fields. */
function fields(shape) {
  return [...String(shape).matchAll(/(\w+)\??\s*:\s*([^;{}]*)(\{?)/g)].filter((m) => m[3] === "" && !/^Record</.test(m[2].trim())).map((m) => m[1]);
}

export function missingData(plan) {
  const title = "Data a contract or task needs that no table holds";
  const names = Object.keys(plan.tables);
  if (names.length === 0 || plan.contracts.length === 0) return skipped("missing_data", title, "no schema.sql or no contracts");
  const columns = names.flatMap((table) => plan.tables[table]);
  const offenders = [];
  const session = lines(plan.files, (name) => !name.startsWith("tasks/")).find(({ line }) => /session cookie|Set-Cookie|session token/i.test(line));
  if (session && !names.some((n) => /session|token/i.test(n)) && !columns.some((c) => /session|token/i.test(c))) {
    offenders.push(at(`schema.sql (${session.file}:${session.n})`, "sign-in sessions: a session cookie is set, but no table or column holds a session or token"));
  }
  const holds = (field) => {
    const name = kebab(field);
    if (field === "id" || columns.includes(name) || names.includes(name)) return true;
    if (name === "password" && columns.includes("password_hash")) return true;
    // priceMinor is price_minor, userId is the id of users, name is name_snapshot.
    if (name.endsWith("_id") && names.some((table) => table.replace(/s$/, "") === name.slice(0, -3))) return true;
    return columns.some((column) => column.startsWith(`${name}_`));
  };
  const seen = new Set();
  for (const contract of plan.contracts.filter((c) => !c.stub)) {
    for (const [side, shape] of [["request", contract.request], ["response", contract.response]]) {
      for (const field of fields(shape)) {
        if (holds(field) || /^(exportedAt|generatedAt|serverTime|ok|error|message|code|fields)$/.test(field) || seen.has(field)) continue;
        seen.add(field);
        offenders.push(at(contract.id, `${contract.method} ${contract.path} ${side} field "${field}" has no column`));
      }
    }
  }
  return result("missing_data", title, offenders, { note: "a field may be meant not to be stored: read each" });
}

// ---- 7. routes said two ways ---------------------------------------------------------------------------------------

export function routeConflicts(plan) {
  const title = "Routes with two methods or two status sets";
  const declared = new Map();
  for (const c of plan.contracts.filter((one) => !one.stub)) declared.set(c.path, new Set([...(declared.get(c.path) ?? []), c.method]));
  const said = new Map();
  const statusSets = new Map();
  const note = (map, key, value, where) => {
    const byValue = map.get(key) ?? map.set(key, new Map()).get(key);
    byValue.set(value, (byValue.get(value) ?? new Set()).add(where));
  };
  const sources = { ...plan.files };
  for (const c of plan.contracts) {
    note(said, c.path, c.method, `contract ${c.id}`);
    const errors = c.statuses.filter((s) => s >= 400).sort();
    if (errors.length > 0) note(statusSets, `${c.method} ${c.path}`, errors.join(","), `contract ${c.id}`);
  }
  for (const [file, text] of Object.entries(sources)) {
    for (const m of text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/api\/[\w/{}:-]*[\w}])/g)) note(said, m[2], m[1], file);
    // Only a written-out list counts as a status set: "it answers 200, 401, 500" or "errors 400, 500".
    for (const sentence of text.split(/(?<=\.)\s+|\n/)) {
      const route = /(GET|POST|PUT|PATCH|DELETE) (\/api\/[\w/{}:-]*[\w}])/.exec(sentence);
      const list = /\b(?:answers|errors) (\d{3}(?:(?:, | or | and |, or |, and )\d{3})+)/.exec(sentence);
      if (!route || !list || (sentence.match(/\/api\//g) ?? []).length > 1) continue;
      const errors = list[1].match(/\d{3}/g).map(Number).filter((s) => s >= 400).sort();
      note(statusSets, `${route[1]} ${route[2]}`, errors.join(","), file);
    }
  }
  if (said.size === 0) return skipped("route_conflicts", title, "no API routes found");
  const show = (byValue) => [...byValue].map(([value, where]) => `${value} (${[...where].slice(0, 3).join(", ")}${where.size > 3 ? ", ..." : ""})`).join(" | ");
  const offenders = [];
  for (const [path, methods] of said) {
    // GET and POST of one path are two routes when each has its own contract.
    const extra = [...methods.keys()].filter((method) => !(declared.get(path) ?? new Set()).has(method));
    if (methods.size > 1 && extra.length > 0) offenders.push(at(path, `methods: ${show(methods)}`));
  }
  for (const [route, sets] of statusSets) if (sets.size > 1) offenders.push(at(route, `error statuses: ${show(sets)}`));
  // The ownership record in the database names its routes with a method too.
  const owner = plan.db?.nodes.find((node) => node.id === "plan:ownership")?.text ?? "";
  const wrong = [...new Set([...owner.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/api\/[\w/{}:-]*[\w}])/g)].filter((m) => declared.has(m[2]) && !declared.get(m[2]).has(m[1])).map((m) => `${m[1]} ${m[2]}`))];
  if (wrong.length > 0) offenders.push(at("state.db plan:ownership", `records ${wrong.length} route(s) with a method no contract has: ${wrong.join(", ")}`));
  return result("route_conflicts", title, offenders);
}

// ---- 8. pages, 9. dependencies, 10. setup tasks -------------------------------------------------------------------

export function pageCoverage(plan) {
  const title = "Pages without a task or never opened in a journey";
  const pages = pagesOf(plan);
  if (pages.length === 0) return skipped("page_coverage", title, "no page routes recorded");
  const opened = new Set(plan.features.flatMap((f) => f.journey.filter((step) => step.do === "goto").map((step) => step.path)));
  const files = plan.features.flatMap((f) => f.tasks.flatMap((t) => t.files ?? t.writeScope ?? []));
  const offenders = [];
  for (const page of pages) {
    const has = page.files.length > 0 ? page.files.some((file) => files.includes(file)) : plan.features.some((f) => f.tasks.some((t) => JSON.stringify(t).includes(`"${page.path}"`) || new RegExp(`(^|\\s)${page.path}([\\s.,]|$)`).test(t.goal ?? "")));
    if (!has) offenders.push(at(page.path, "no task writes this page"));
    if (!opened.has(page.path)) offenders.push(at(page.path, "no journey opens this page"));
  }
  return result("page_coverage", title, offenders, { note: `of ${pages.length} pages` });
}

export function journeySteps(plan) {
  const title = "Journey steps that cannot pass as written";
  const journeys = plan.features.filter((f) => f.journey.length > 0);
  if (journeys.length === 0) return skipped("journey_steps", title, "no journeys recorded");
  const generated = /randomUUID|generated id|new [\w ]*ids?\b/i.test(Object.values(plan.files).join("\n"));
  const offenders = [];
  const toRead = [];
  for (const feature of journeys) {
    for (const [index, step] of feature.journey.entries()) {
      const next = feature.journey[index + 1];
      const refused = next?.do === "expectStatus" && next.status === 400;
      const said = `${step.method ?? step.do} ${step.path ?? ""} ${step.body ?? step.value ?? ""}`;
      // The journey runner fills `{id}` with the id of the last answer, so it needs a request before it. No other name is filled.
      const unfilled = /\{(?!id\})\w+\}|\/:\w+/.test(step.path ?? "") || ((step.path ?? "").includes("{id}") && !feature.journey.slice(0, index).some((one) => one.do === "request"));
      if (unfilled) offenders.push(at(feature.file, `nothing fills the placeholder: ${said}`));
      else if (generated && /"\w+Id"\s*:\s*"[a-z]+-\d+"/i.test(step.body ?? "")) {
        // Where a refusal is expected the step passes, but maybe for the unknown id and not for what it is about.
        if (refused) toRead.push(at(feature.file, `the refusal may come from the made-up id alone: ${said}`));
        else offenders.push(at(feature.file, `an id the app makes itself is written in advance: ${said}`));
      }
      if (/\b20\d\d-\d\d-\d\d/.test(said) && !/\b20([01]\d|2[0-4])-/.test(said)) toRead.push(at(feature.file, `a fixed date, which will one day be past: ${said}`));
    }
  }
  const once = (list) => [...new Map(list.map((one) => [`${one.where} ${one.text}`, one])).values()];
  return result("journey_steps", title, once(offenders), { toRead: once(toRead), note: "only placeholders and ids written in advance are checked; nothing is run" });
}

export function unfitChecks(plan) {
  const title = "Checks that do not fit their function";
  const docs = new Map(plan.taskDocs.map((d) => [d.id, d]));
  const offenders = [];
  let seen = 0;
  for (const feature of plan.features) {
    for (const task of feature.tasks) {
      const exports = [...(docs.get(task.id)?.text ?? "").matchAll(/^- Exports `([^`]+)` \([^)]*\): (.+)$/gm)].map((m) => ({ name: m[1], signature: m[2] }));
      for (const check of task.checks ?? []) {
        const example = check.example ?? {};
        const one = { id: check.id, kind: check.kind, exportName: check.exportName, input: example.input ?? "", expected: example.expected ?? "", assertion: example.assertion ?? "" };
        const signature = one.kind === "unit" && one.assertion !== "module_contract" ? fit.signatureFor(one, exports) : null;
        if (signature === null) continue;
        seen += 1;
        const why = fit.misfits(one, signature);
        if (why.length > 0) offenders.push(at(feature.file, `${one.id} calls ${fit.callOf(one)}, but ${signature.text}: it ${why.join(" and ")}`));
      }
    }
  }
  if (seen === 0) return skipped("unfit_checks", title, "no unit check whose function has a signature in a task file");
  return result("unfit_checks", title, offenders, { note: `of ${seen} unit checks with a signature` });
}

/** The router's form where the plan names the starter's router; else the form most of the handlers have. */
/** Unit checks that only ask whether the export is there, planned so or given up by the planner. */
export function existenceChecks(plan) {
  const title = "Checks that only confirm that something exists";
  const units = plan.features.flatMap((feature) => feature.tasks.flatMap((task) => (task.checks ?? []).filter((check) => check.kind === "unit").map((check) => ({ feature, check }))));
  if (units.length === 0) return skipped("existence_checks", title, "no unit check");
  const offenders = units.filter(({ check }) => check.example?.assertion === "module_contract").map(({ feature, check }) => at(feature.file, `${check.id} (${check.exportName ?? "no export"})`));
  return result("existence_checks", title, offenders, { note: `of ${units.length} unit checks` });
}

export function handlerShapes(plan) {
  const title = "Route handlers in another shape than the plan's own";
  const request = "takes a Request";
  const handlers = plan.taskDocs.flatMap((doc) =>
    [...doc.text.matchAll(/^- Exports `(GET|POST|PUT|PATCH|DELETE)` \([^)]*\): (\1\(.*)$/gm)].map((m) => {
      const takesRequest = /^\w+\(\s*(\)|\w+\??\s*:\s*Request\b)/.test(m[2]) && !/\)\s*:\s*(?![^]*Response)\S/.test(m[2]);
      return { doc, signature: m[2], shape: takesRequest ? request : m[2].slice(m[1].length).replace(/\w+\??\s*:/g, "").replace(/\s+/g, "") };
    }),
  );
  if (handlers.length === 0) return skipped("handler_shapes", title, "no task file exports a route handler");
  const counts = new Map();
  for (const one of handlers) counts.set(one.shape, (counts.get(one.shape) ?? 0) + 1);
  const own = (plan.files["ARCHITECTURE.md"] ?? "").includes("src/http/router.ts") ? request : [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const offenders = handlers.filter((one) => one.shape !== own).map((one) => at(one.doc.id, one.signature));
  return result("handler_shapes", title, offenders, { note: `of ${handlers.length} exported handlers` });
}

/** A feature's index that hands out its pages next to server code: whoever imports it for one gets the other. */
export function pagesBehindIndex(plan) {
  const title = "Pages that would pull server code into the browser";
  const doors = plan.taskDocs.filter((doc) => /^- Owned Write Scope:.*src\/features\/[^/`]+\/index\.ts`/m.test(doc.text));
  if (doors.length === 0) return skipped("pages_behind_index", title, "no task file writes a feature's index.ts");
  const offenders = doors.flatMap((doc) => {
    const exports = [...doc.text.matchAll(/^- Exports `([^`]+)` \((\w+)\)/gm)];
    return exports.some((m) => m[2] !== "component" && m[2] !== "type") ? exports.filter((m) => m[2] === "component").map((m) => at(doc.id, `index.ts exports the page ${m[1]} next to server code`)) : [];
  });
  return result("pages_behind_index", title, offenders, { note: `of ${doors.length} index files` });
}

/** From the plan's own table; an older plan has none, so a task text that leads to the page is looked for. */
export function unreachablePages(plan) {
  const title = "Pages nobody can reach";
  const rows = [...(plan.files["ARCHITECTURE.md"] ?? "").matchAll(/^\| `(\/[^`]*)` \| (?:anyone|signed in) \| ([^|]*) \|/gm)];
  if (rows.length > 0) {
    const offenders = rows.filter((row) => row[2].trim() === "nothing").map((row) => at("ARCHITECTURE.md", row[1]));
    return result("unreachable_pages", title, offenders, { note: `of ${rows.length} pages` });
  }
  // Without a recorded page list, the addresses the journeys open are the pages.
  const opened = plan.features.flatMap((f) => (f.journey ?? []).filter((step) => step.do === "goto").map((step) => step.path));
  const routes = [...new Set([...pagesOf(plan).map((page) => page.path), ...opened].filter((route) => route !== "/"))];
  if (routes.length === 0 || plan.taskDocs.length === 0) return skipped("unreachable_pages", title, "no pages besides the front page, or no task files");
  const said = plan.taskDocs.map((doc) => doc.text).join("\n");
  const offenders = routes.filter((route) => {
    const address = `${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`;
    const lead = "\\b(?:link\\w*|menu|redirect\\w*|navigat\\w*|goes to|go to|sends? (?:them |the \\w+ )?to)\\b";
    return !new RegExp(`${lead}[^.\\n]{0,80}${address}|${address}[^.\\n]{0,40}\\b(?:link|menu entry)\\b`, "i").test(said);
  });
  return result("unreachable_pages", title, offenders.map((route) => at("tasks", `no task links to ${route}`)), { note: `of ${routes.length} pages, read from the task texts` });
}

export function missingDependencies(plan) {
  const title = "Tasks naming another feature's route without depending on it";
  const owned = plan.contracts.filter((c) => !c.stub && c.feature);
  const featureOf = new Map(plan.features.flatMap((f) => f.tasks.map((t) => [t.id, f.id])));
  if (owned.length === 0 || plan.taskDocs.length === 0 || featureOf.size === 0) return skipped("missing_dependencies", title, "no contracts, task files or features");
  const docs = new Map(plan.taskDocs.map((d) => [d.id, d]));
  const closure = (id, seen = new Set()) => {
    for (const dep of docs.get(id)?.dependsOn ?? []) if (!seen.has(dep)) closure(dep, seen.add(dep));
    return seen;
  };
  const offenders = [];
  for (const doc of plan.taskDocs) {
    const own = featureOf.get(doc.id);
    if (!own) continue;
    const before = closure(doc.id);
    // The task that writes the route has to come first; without one to point at, any task of its feature will do.
    const reached = (c) => {
      const writers = plan.features.filter((f) => f.id === c.feature).flatMap((f) => f.tasks).filter((t) => /-route$/.test(t.id) && (t.contractIds ?? []).includes(c.id));
      return writers.length > 0 ? writers.some((t) => before.has(t.id)) : [...before].some((dep) => featureOf.get(dep) === c.feature);
    };
    const text = `${doc.goal}\n${doc.scope}`;
    const names = new Set(owned.filter((c) => c.feature !== own && new RegExp(`${c.path.replace(/[{}]/g, "\\$&")}(?![\\w/{-])`).test(text) && !reached(c)).map((c) => `${c.path} of ${c.feature}`));
    for (const name of names) offenders.push(at(doc.file, `names ${name}, which is not among its dependencies`));
  }
  return result("missing_dependencies", title, offenders);
}

/** Things a setup task can be about that the project's answers may rule out. */
const RULED_OUT = [
  { what: "tenant work", task: /tenant|multi-?org|organi[sz]ation isolation/i, when: /single_space|one (bakery|shop|space)|no tenant/i },
  { what: "payment work", task: /payment|billing|checkout|stripe/i, when: /no online payment|no_payments/i },
  { what: "message sending", task: /e-?mail|notification|sms|webhook/i, when: /no (outbound )?messages/i },
];

export function setupTasks(plan) {
  const title = "Setup tasks that fit no decision or repeat a feature";
  const setup = plan.taskDocs.filter((d) => /^P0\./.test(d.id));
  if (setup.length === 0) return skipped("setup_tasks", title, "no setup task files");
  const decided = `${plan.files["DECISIONS.md"] ?? ""}\n${explicitAnswers(plan).map((a) => a.text).join("\n")}`;
  const offenders = [];
  for (const doc of setup) {
    const about = doc.goal;
    for (const rule of RULED_OUT) if (rule.task.test(about) && rule.when.test(decided)) offenders.push(at(doc.file, `${rule.what}, ruled out by the decisions: ${about}`));
    for (const [word, pattern] of [["sign-in sessions", /auth|session/i], ["migrations", /migration/i]]) {
      const twins = plan.features.flatMap((f) => f.tasks).filter((t) => pattern.test(t.id));
      const twin = twins.find((t) => /session|migration/i.test(t.id)) ?? twins[0];
      if (pattern.test(about) && twin) offenders.push(at(doc.file, `${word} also built by feature task ${twin.id}: ${about}`));
    }
  }
  return result("setup_tasks", title, offenders, { note: `of ${setup.length} setup tasks` });
}

// ---- 11. traceability -----------------------------------------------------------------------------------------------

/** What a task says it is for: the group it was planned from, and what it says it delivers. */
const citedBy = (task) => [...(task.requirementIds ?? []), ...(task.delivers ?? [])];

function tasksWithRequirements(plan) {
  const out = new Map();
  for (const t of plan.snapshot?.tasks ?? []) out.set(t.taskId, t.implementsRequirementIds ?? []);
  for (const t of plan.features.flatMap((f) => f.tasks)) out.set(t.id, citedBy(t));
  for (const d of plan.taskDocs) if (!out.has(d.id)) out.set(d.id, [...new Set(d.text.match(/\b(LEAFGROUP-\d+|CAP-[\w-]+|RULE-[\w-]+)/g) ?? [])]);
  return out;
}

/** With a product plan the requirements are its capabilities and rules; else the groups the feature planner was given. */
function requirementIds(plan) {
  if (plan.product) return [...plan.product.capabilities.filter((c) => c.priority === "must" || c.priority === "should"), ...plan.product.rules].map((r) => r.id);
  const groups = plan.features.flatMap((f) => f.groups.map((g) => g.groupId));
  const nodes = (plan.db?.nodes ?? []).filter((n) => /^LEAFGROUP-/.test(n.id)).map((n) => n.id);
  return [...new Set([...groups, ...nodes])];
}

export function requirementsWithoutTask(plan) {
  const title = "Requirements without a task";
  const ids = requirementIds(plan);
  const tasks = tasksWithRequirements(plan);
  if (ids.length === 0 || tasks.size === 0) return skipped("requirements_without_task", title, "no requirements or no tasks recorded");
  const cited = new Set([...tasks.values()].flat());
  const note = plan.product ? `of ${ids.length} capabilities and rules` : `of ${ids.length} requirement groups; a group can hold many requirements, and its tasks may cover only some`;
  return result("requirements_without_task", title, ids.filter((id) => !cited.has(id)).map((id) => at(id, "no task cites it")), { note });
}

export function tasksWithoutRequirement(plan) {
  const title = "Tasks without a requirement";
  const tasks = tasksWithRequirements(plan);
  if (tasks.size === 0) return skipped("tasks_without_requirement", title, "no tasks recorded");
  const offenders = [...tasks].filter(([, ids]) => ids.length === 0).map(([id]) => at(id, /^(P0\.|FI-)/.test(id) ? "setup or wiring task EF always adds" : "feature task"));
  return result("tasks_without_requirement", title, offenders, { note: `of ${tasks.size} tasks` });
}

export function capabilityCoverage(plan) {
  const title = "Capabilities without a task or a journey";
  if (!plan.product) return skipped("capability_coverage", title, "the project has no product plan");
  const offenders = [];
  for (const capability of plan.product.capabilities.filter((c) => c.priority === "must" || c.priority === "should")) {
    const owners = plan.features.filter((f) => f.tasks.some((t) => citedBy(t).includes(capability.id)));
    if (owners.length === 0) offenders.push(at(capability.id, `${capability.title}: no feature or task`));
    else if (!owners.some((f) => f.journey.length > 0)) offenders.push(at(capability.id, `${capability.title}: no journey in the feature that builds it`));
  }
  return result("capability_coverage", title, offenders, { note: "whether a journey's steps prove the acceptance cases is not checked" });
}

// ---- 12. research, 13. version one ----------------------------------------------------------------------------------

export function research(plan) {
  const title = "Research facts with a real source";
  const patterns = plan.product?.patterns ?? [];
  const citations = plan.db?.meta.research_citations;
  let cited = null;
  try {
    cited = citations === undefined ? null : JSON.parse(citations);
  } catch {
    cited = null;
  }
  if (patterns.length === 0 && cited === null) return skipped("research", title, "no research record and no product plan");
  const sourced = [...patterns.filter((p) => p.source !== "general_knowledge").map((p) => at(p.source, p.pattern)), ...(cited ?? []).map((c) => at(c.url ?? c.id ?? "source", c.title ?? c.claim ?? JSON.stringify(c)))];
  const general = patterns.filter((p) => p.source === "general_knowledge");
  const note = patterns.length > 0 ? `${general.length} facts from general knowledge` : "facts from general knowledge: not checked (no product plan lists any)";
  return result("research", title, sourced, { note, offenders: sourced });
}

export function firstVersion(plan) {
  const title = "Of three answers, how many the files give: what is in version 1, what comes later, why";
  const text = Object.values(plan.files).join("\n");
  const section = (name) => new RegExp(`^## (${name})[^\\n]*\\n+(?<body>[\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "im").exec(plan.files["PRODUCT.md"] ?? text)?.groups.body ?? "";
  const now = section("Version 1|What (is|goes) in(to)? (version 1|the first version)|First version");
  const later = section("Comes later|Later|Deferred|After version 1");
  const answers = [
    ["what is in version 1", /\S/.test(now)],
    ["what comes later", /\S/.test(later)],
    // "- **Title**: reason (from ...)" or a sentence with "because".
    ["why it waits", /^- .*?: .{15,}|\bbecause\b/im.test(later)],
  ];
  const missing = answers.filter(([, has]) => !has).map(([name]) => at("plan files", `not said: ${name}`));
  return { ...result("first_version", title, missing), value: answers.length - missing.length };
}

// ---- 14. size -------------------------------------------------------------------------------------------------------

export function size(plan) {
  const turns = plan.db?.turns ?? null;
  const counted = turns?.filter((t) => t.input !== null || t.output !== null) ?? [];
  const waves = new Set(plan.taskDocs.map((d) => d.wave).filter((w) => w !== null));
  const count = (id, title, value, note = "") => ({ id, title, value, offenders: [], toRead: [], note });
  const sum = (key) => counted.reduce((total, t) => total + (t[key] ?? 0), 0);
  const unknown = turns ? turns.length - counted.length : 0;
  const callNote = unknown > 0 ? `${unknown} recorded calls have no token count` : "calls outside a recorded session are not counted";
  return [
    count("features", "Features", plan.features.length || null),
    count("tasks", "Tasks", plan.taskDocs.length || (plan.snapshot?.tasks?.length ?? null)),
    count("waves", "Waves (with the setup wave)", waves.size || null),
    count("calls", "Model calls recorded", turns && turns.length > 0 ? turns.length : null, callNote),
    count("input_tokens", "Input tokens of those calls", counted.length > 0 ? sum("input") : null, callNote),
    count("output_tokens", "Output tokens of those calls", counted.length > 0 ? sum("output") : null, callNote),
  ];
}

const TEST_FILE = /^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const LOGIC_FILE = /^src\/(?:.*\/)?(?!index\.|types?\.|main\.)[^/]+\.[cm]?[jt]sx?$/i;

export function codeTasksWithoutTest(plan) {
  const code = plan.taskDocs.filter((doc) => doc.wave > 0 && doc.writes.some((file) => LOGIC_FILE.test(file) && !/\.d\.ts$/.test(file)));
  const offenders = code.filter((doc) => !doc.writes.some((file) => TEST_FILE.test(file))).map((doc) => at(doc.file, `${doc.id} writes code and no test file`));
  return result("code_tasks_without_test", "Code tasks without a test of their own", offenders, { note: `of ${code.length} code tasks` });
}

export function stepsOutsideFiles(plan) {
  const inside = (file, writes) => writes.length === 0 || writes.some((entry) => (entry.includes("*") ? file.startsWith(entry.replace(/\*.*$/, "")) : entry === file));
  const offenders = plan.taskDocs.flatMap((doc) => [...new Set(doc.steps)].filter((file) => !inside(file, doc.writes)).map((file) => at(doc.file, `a step points at ${file}, which the task may not write`)));
  return result("steps_outside_files", "Steps pointing outside the task's files", offenders);
}

export function scorePlan(plan) {
  return [
    contradictions(plan),
    machineRequirements(plan),
    machineText(plan),
    idleFeatures(plan),
    emptyTasks(plan),
    codeTasksWithoutTest(plan),
    stepsOutsideFiles(plan),
    openQuestions(plan),
    missingData(plan),
    routeConflicts(plan),
    pageCoverage(plan),
    unreachablePages(plan),
    journeySteps(plan),
    unfitChecks(plan),
    existenceChecks(plan),
    handlerShapes(plan),
    pagesBehindIndex(plan),
    missingDependencies(plan),
    setupTasks(plan),
    requirementsWithoutTask(plan),
    tasksWithoutRequirement(plan),
    capabilityCoverage(plan),
    research(plan),
    firstVersion(plan),
    ...size(plan),
  ];
}

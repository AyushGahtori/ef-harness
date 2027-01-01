/**
 * The journeys the improved planner is asked to write, for the six base apps. NOT written by a model: each app lists
 * the controls its screens have (all of them, as a screen plan would), and one fixed template per kind of behaviour
 * turns a control into "do it, look, reload, look again". The templates know nothing about the broken variants, and
 * journeys are the same for every variant of an app.
 */
import type { BenchmarkApp, BenchmarkCheck } from "./types.js";

type Step = Record<string, unknown>;

const goto = (path = "/"): Step => ({ do: "goto", path });
const fill = (target: string, value: string): Step => ({ do: "fill", target, value });
const click = (target: string): Step => ({ do: "click", target });
const see = (text: string): Step => ({ do: "expectText", text });
const gone = (text: string): Step => ({ do: "expectNoText", text });
const checked = (target: string, on: boolean): Step => ({ do: "expectChecked", target, checked: on });
const holds = (target: string, value: string): Step => ({ do: "expectValue", target, value });
const count = (target: string, n: number): Step => ({ do: "expectCount", target, count: n });
const reload: Step = { do: "reload" };
const call = (method: string, path: string, body?: unknown, extra: Step = {}): Step => ({ do: "request", method, path, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...extra });
const status = (code: number): Step => ({ do: "expectStatus", status: code });
const answers = (contains: string): Step => ({ do: "expectBody", contains });
const lacks = (contains: string): Step => ({ do: "expectNoBody", contains });
const run = (args: readonly string[], files: Record<string, string>): Step => ({ do: "run", args, files });
const exits = (code: number): Step => ({ do: "expectExit", code });

/** One screen's way of making a thing: the clicks that open the form, then each field, then the button. */
interface Form {
  readonly open: readonly Step[];
  readonly fields: (values: readonly string[]) => Step[];
  readonly submit: string;
}

const add = (form: Form, values: readonly string[]): Step[] => [...form.open, ...form.fields(values), click(form.submit)];

/** Create two, see both, reload, see both. */
const create = (form: Form, first: readonly string[], second: readonly string[]): Step[] => [
  ...add(form, first),
  ...add(form, second),
  see(first[0]!),
  see(second[0]!),
  reload,
  see(first[0]!),
  see(second[0]!),
];

/** Tick the first, the second stays unticked; reload, the same. */
const tick = (box: (item: string) => string, done: string, open: string): Step[] => [
  click(box(done)),
  checked(box(done), true),
  checked(box(open), false),
  reload,
  checked(box(done), true),
  checked(box(open), false),
];

/** Each narrowing control: what it keeps is seen, what it leaves out is not. */
const narrows = (action: Step, keeps: string, drops: string): Step[] => [action, see(keeps), gone(drops)];

/** Delete the one added last: it is gone and the other stays, also after a reload. */
const remove = (button: (item: string) => string, victim: string, stays: string): Step[] => [
  click(button(victim)),
  gone(victim),
  see(stays),
  reload,
  gone(victim),
  see(stays),
];

const todoForm: Form = { open: [], fields: ([title]) => [fill("label=New task", title!)], submit: "role=button[name=Add task]" };
const toggle = (item: string): string => `role=checkbox[name=Toggle ${item}]`;

const noteForm: Form = {
  open: [click("role=button[name=New note]")],
  fields: ([title, body, category]) => [fill("label=Title", title!), fill("label=Body", body!), fill("label=Category", category!)],
  submit: "role=button[name=Save note]",
};
const noteRow = (title: string): string => `li:has-text("${title}")`;

const account = (email: string, password: string): Step[] => [fill("label=Email", email), fill("label=Password", password)];
const bookmarkForm: Form = { open: [], fields: ([title, url]) => [fill("label=Bookmark title", title!), fill("label=Bookmark URL", url!)], submit: "role=button[name=Save bookmark]" };

const intakeForm: Form = {
  open: [],
  fields: ([name, email, notes, attachment]) => [fill("label=Full name", name!), fill("label=Email", email!), fill("label=Notes", notes!), fill("label=Attachment", attachment!)],
  submit: "role=button[name=Submit]",
};

const CSV = { "items.csv": "item,qty,unit_cents\nPen,2,150\nBook,1,1200\n" };
const invoice = (...options: string[]): Step => run(["--file", "items.csv", ...options], CSV);

export const PLANNED_JOURNEYS: Readonly<Record<string, Readonly<Record<string, readonly Step[]>>>> = {
  "01-static-todo": {
    "F-TodoCrud": [
      goto(),
      ...create(todoForm, ["Buy milk"], ["Post letter"]),
      ...tick(toggle, "Buy milk", "Post letter"),
      ...remove((item) => `role=button[name=Delete ${item}]`, "Post letter", "Buy milk"),
    ],
    "F-TodoFilter": [
      goto(),
      ...add(todoForm, ["Walk dog"]),
      see("1 item left"),
      ...add(todoForm, ["Water plants"]),
      see("2 items left"),
      click(toggle("Walk dog")),
      see("1 item left"),
      ...narrows(click("role=button[name=Active]"), "Water plants", "Walk dog"),
      ...narrows(click("role=button[name=Completed]"), "Walk dog", "Water plants"),
      click("role=button[name=All]"),
      see("Walk dog"),
      see("Water plants"),
    ],
  },
  "02-vite-react-notes": {
    "F-NotesCrud": [
      goto(),
      ...create(noteForm, ["Architecture plan", "One two three four", "work"], ["Grocery run", "eggs", "ideas"]),
      // The chosen option is shown beside its note.
      count(`${noteRow("Architecture plan")}:has-text("work")`, 1),
      // Search.
      ...narrows(fill("label=Search notes", "Grocery"), "Grocery run", "Architecture plan"),
      fill("label=Search notes", ""),
      see("Architecture plan"),
      // Cancel changes nothing.
      click("role=button[name=Architecture plan]"),
      fill("label=Title", "Thrown away"),
      click("role=button[name=Cancel]"),
      see("Architecture plan"),
      gone("Thrown away"),
      // Change: the new value, not the old one, no second copy; the form holds it after a reload.
      click("role=button[name=Architecture plan]"),
      fill("label=Title", "Harbour survey"),
      fill("label=Body", "rewritten body text"),
      click("role=button[name=Save note]"),
      see("Harbour survey"),
      gone("Architecture plan"),
      count("li", 2),
      reload,
      see("Harbour survey"),
      count("li", 2),
      click("role=button[name=Harbour survey]"),
      holds("label=Title", "Harbour survey"),
      holds("label=Body", "rewritten body text"),
      click("role=button[name=Cancel]"),
      ...remove((item) => `${noteRow(item)} button:has-text("Delete")`, "Grocery run", "Harbour survey"),
    ],
    "F-NotesStats": [
      goto(),
      ...add(noteForm, ["Draft", "alpha beta gamma", "general"]),
      click("role=button[name=Stats]"),
      see("3 words written"),
      see("1 note total"),
      click("role=button[name=Notes]"),
      see("Draft"),
    ],
  },
  "03-express-sqlite": {
    "F-ExpenseCrud": [
      call("POST", "/api/expenses", { title: "", amount_cents: 100, category: "food" }),
      status(400),
      call("POST", "/api/expenses", { title: "Coffee", amount_cents: 450, category: "food" }),
      status(201),
      answers("Coffee"),
      call("POST", "/api/expenses", { title: "Ferry", amount_cents: 900, category: "travel" }),
      status(201),
      call("GET", "/api/expenses"),
      answers("Coffee"),
      answers("Ferry"),
      call("GET", "/api/expenses?category=food"),
      answers("Coffee"),
      lacks("Ferry"),
      call("POST", "/api/expenses", { title: "Stamps", amount_cents: 130, category: "office" }),
      status(201),
      call("DELETE", "/api/expenses/{id}"),
      status(204),
      call("GET", "/api/expenses"),
      lacks("Stamps"),
      answers("Coffee"),
      answers("Ferry"),
    ],
    "F-ExpenseSummary": [
      call("POST", "/api/expenses", { title: "Train", amount_cents: 1250, category: "travel" }),
      status(201),
      call("GET", "/api/summary"),
      status(200),
      answers("total_cents"),
    ],
  },
  "04-fullstack-auth": {
    "F-Auth": [
      call("POST", "/api/register", { email: "dana@local.test", password: "danapass1" }),
      status(201),
      call("GET", "/api/me"),
      status(200),
      answers("dana@local.test"),
      call("POST", "/api/logout"),
      call("GET", "/api/me", undefined, { cookie: "before" }),
      status(401),
      call("POST", "/api/login", { email: "dana@local.test", password: "wrong-pass" }),
      status(401),
      call("POST", "/api/login", { email: "dana@local.test", password: "danapass1" }),
      status(200),
      goto(),
      ...account("alice@local.test", "secret123"),
      click("role=button[name=Register]"),
      see("Signed in as alice@local.test"),
      click("role=button[name=Sign out]"),
      see("Not signed in"),
      reload,
      see("Not signed in"),
      gone("alice@local.test"),
      ...account("alice@local.test", "secret123"),
      click("role=button[name=Sign in]"),
      see("Signed in as alice@local.test"),
    ],
    "F-PrivateBookmarks": [
      goto(),
      ...account("bob@local.test", "bobpass123"),
      click("role=button[name=Register]"),
      ...create(bookmarkForm, ["MDN Docs", "https://developer.mozilla.org"], ["Node Guide", "https://nodejs.org"]),
      click("role=button[name=Sign out]"),
      ...account("carol@local.test", "carolpass1"),
      click("role=button[name=Register]"),
      see("Signed in as carol@local.test"),
      gone("MDN Docs"),
      gone("Node Guide"),
    ],
  },
  "05-cli-tool": {
    "F-CliCalc": [
      invoice(),
      exits(0),
      answers("Total: $15.00"),
      invoice("--tax", "20", "--discount", "10"),
      exits(0),
      answers("Discount: -$1.50"),
      answers("Tax: $2.70"),
      answers("Total: $16.20"),
    ],
    "F-CliRunner": [
      invoice("--json"),
      exits(0),
      answers('"totalCents":1500'),
      invoice("--tax", "10", "--json"),
      answers('"totalCents":1650'),
      invoice("--discount", "10", "--json"),
      answers('"totalCents":1350'),
      run(["--file", "missing.csv"], {}),
      exits(1),
    ],
  },
  "06-form-upload": {
    "F-FormValidation": [
      goto(),
      ...create(intakeForm, ["Ada Lovelace", "ada@notes.local", "First packet", "ada.txt"], ["Alan Turing", "alan@notes.local", "Second packet", "alan.txt"]),
      // Every field that was typed is read back: what the screen does not show, the list does.
      see("ada.txt"),
      call("GET", "/api/submissions"),
      answers("First packet"),
      answers("Second packet"),
    ],
    "F-FileUpload": [
      goto(),
      ...add(intakeForm, ["Grace Hopper", "grace@navy.local", "Third packet", "grace.txt"]),
      see("grace.txt"),
      reload,
      see("Grace Hopper"),
      see("grace.txt"),
    ],
  },
};

/** The same app with these journeys in place of the old planner's. */
export function withPlannedJourneys(app: BenchmarkApp): BenchmarkApp {
  const journeys = PLANNED_JOURNEYS[app.id];
  if (journeys === undefined) return app;
  return {
    ...app,
    features: app.features.map((feature) => ({ ...feature, journey: journeys[feature.id] ?? feature.journey ?? [] })),
    checks: app.checks.map((check) => {
      const rest: { -readonly [Key in keyof BenchmarkCheck]: BenchmarkCheck[Key] } = { ...check };
      delete rest.journeySteps;
      return rest;
    }),
  };
}

// Test helper: the stand-in model building a small web app with screens, a to-do list on the React and Vite starter EF
// writes. It answers the design, planning, coding and wiring stages; the questions are left to good-model.
import { advertisedRequirementIds } from "@ef-harness/planner";
import { jsonTurn } from "./good-model.js";
import type { ModelRequest, Said } from "./scripted-host.js";

export const WEB_IDEA =
  "Build a small to-do list web app in React: add a task, tick it off, delete it, and keep the list saved in the browser.";

export const ADD_FEATURE = "F-Add";
export const DELETE_FEATURE = "F-Delete";

/** The line of the delete button that does the deleting, and one that only copies the list: no unit check sees it. */
const DELETES = "    <button type=\"button\" aria-label={deleteLabel(item.title)} onClick={() => setItems(removeItem(items, item))}>";
export const DELETES_NOTHING = "    <button type=\"button\" aria-label={deleteLabel(item.title)} onClick={() => setItems([...items])}>";

const LIST_TS = `export interface Item {
  title: string;
  done: boolean;
}

export function cleanTitle(value: string): string {
  return value.trim();
}

export function load(): Item[] {
  try {
    return JSON.parse(localStorage.getItem("todo.items") ?? "[]") as Item[];
  } catch {
    return [];
  }
}

export function save(items: Item[]): void {
  localStorage.setItem("todo.items", JSON.stringify(items));
}
`;

const TODOS_TSX = `import React, { useEffect, useState } from "react";
import { cleanTitle, load, save, type Item } from "./list";
import { addWord } from "./words";

export interface RowActionProps {
  item: Item;
  items: Item[];
  setItems: (next: Item[]) => void;
}

export function Todos(props: { RowAction?: React.ComponentType<RowActionProps>; Footer?: React.ComponentType<{ onClear: () => void }> }): React.ReactElement {
  const { RowAction, Footer } = props;
  const [items, setItems] = useState<Item[]>(load);
  const [title, setTitle] = useState("");
  useEffect(() => save(items), [items]);
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const clean = cleanTitle(title);
    if (clean) setItems([...items, { title: clean, done: false }]);
    setTitle("");
  };
  const tick = (item: Item, done: boolean) => setItems(items.map((other) => (other === item ? { ...other, done } : other)));
  return (
    <section>
      <form onSubmit={add}>
        <label htmlFor="title">New task</label>
        <input id="title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <button type="submit">{addWord("")}</button>
      </form>
      {items.length === 0 ? <p>Nothing to do</p> : <p>{items.filter((item) => item.done).length + " of " + items.length + " done"}</p>}
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            <input type="checkbox" aria-label={"Done: " + item.title} checked={item.done} onChange={(event) => tick(item, event.target.checked)} />
            <span>{item.title}</span>
            {RowAction ? <RowAction item={item} items={items} setItems={setItems} /> : null}
          </li>
        ))}
      </ul>
      {Footer ? <Footer onClear={() => setItems([])} /> : null}
    </section>
  );
}
`;

const ADD_WORDS_TS = `export function addWord(value: string): string {
  return value === "" ? "Add" : value + " add";
}
`;

const DELETE_WORDS_TS = `export function allWord(value: string): string {
  return value + " all";
}
`;

const REMOVE_TS = `export function deleteLabel(title: string): string {
  return \`Delete \${title}\`;
}

export function removeItem<T>(items: T[], item: T): T[] {
  return items.filter((other) => other !== item);
}
`;

const deleteControls = (deletes: string): string => `import React from "react";
import { deleteLabel, removeItem } from "./remove";
import { allWord } from "./words";

export function DeleteButton<T extends { title: string }>({ item, items, setItems }: { item: T; items: T[]; setItems: (next: T[]) => void }): React.ReactElement {
  return (
${deletes}
      Delete
    </button>
  );
}

export function DeleteAll({ onClear }: { onClear: () => void }): React.ReactElement {
  return (
    <button type="button" onClick={onClear}>
      {allWord("Delete")}
    </button>
  );
}
`;

/** The two things asked for once the app is finished. */
export const CHANGE_ASKED = 'Change the button text from "Add" to "Add task".';
export const FEATURE_ASKED = "Add a new feature: a note under the list that says where it is saved.";
export const NOTE = "Saved in this browser only";

const NOTE_JS = `export function footerNote() {
  return "${NOTE}";
}
`;

const NOTE_TS = `export function footerNote(): string {
  return "${NOTE}";
}
`;

/** The same two features as a page of plain HTML and JavaScript: nothing to install, nothing to build. */
export const PLAIN_IDEA =
  "Build a small to-do list web page in plain HTML and JavaScript, no packages: add a task, tick it off, delete it, and keep the list saved in the browser.";

const PLAIN_FILES: Readonly<Record<string, string>> = {
  "src/add/list.js": `export function cleanTitle(value) {
  return String(value).trim();
}

export function load() {
  try {
    return JSON.parse(localStorage.getItem("todo.items") ?? "[]");
  } catch {
    return [];
  }
}

export function save(items) {
  localStorage.setItem("todo.items", JSON.stringify(items));
}
`,
  "src/add/words.js": `export function addWord(value) {
  return value === "" ? "Add" : value + " add";
}
`,
  "src/add/todos.js": `import { cleanTitle, load, save } from "./list.js";
import { addWord } from "./words.js";

export function mountTodos(root, controls = {}) {
  const items = load();
  root.innerHTML = '<h1>To-do</h1><form><label for="title">New task</label> <input id="title" autocomplete="off"> <button type="submit"></button></form><p></p><ul></ul>';
  const input = root.querySelector("input");
  root.querySelector("button").textContent = addWord("");
  const render = () => {
    root.querySelector("p").textContent = items.length ? items.filter((item) => item.done).length + " of " + items.length + " done" : "Nothing to do";
    root.querySelector("ul").replaceChildren(...items.map(row));
    save(items);
  };
  const row = (item) => {
    const line = document.createElement("li");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = item.done;
    box.setAttribute("aria-label", "Done: " + item.title);
    box.addEventListener("change", () => {
      item.done = box.checked;
      render();
    });
    const name = document.createElement("span");
    name.textContent = item.title;
    line.append(box, name, ...(controls.deleteButton ? [controls.deleteButton(item, items, render)] : []));
    return line;
  };
  root.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = cleanTitle(input.value);
    if (title) items.push({ title, done: false });
    input.value = "";
    render();
  });
  if (controls.deleteAll) root.append(controls.deleteAll(items, render));
  render();
}
`,
  "src/delete/remove.js": `export function deleteLabel(title) {
  return "Delete " + title;
}

export function removeItem(items, item) {
  const at = items.indexOf(item);
  if (at >= 0) items.splice(at, 1);
}
`,
  "src/delete/words.js": `export function allWord(value) {
  return value + " all";
}
`,
  "src/delete/controls.js": `import { deleteLabel, removeItem } from "./remove.js";
import { allWord } from "./words.js";

function button(words, act) {
  const made = document.createElement("button");
  made.type = "button";
  made.textContent = words;
  made.addEventListener("click", act);
  return made;
}

export function deleteButton(item, items, render) {
  const made = button("Delete", () => {
    removeItem(items, item);
    render();
  });
  made.setAttribute("aria-label", deleteLabel(item.title));
  return made;
}

export function deleteAll(items, render) {
  return button(allWord("Delete"), () => {
    items.length = 0;
    render();
  });
}
`,
};

const block = (file: string, search: string, replace: string): string => `${file}\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;
const write = (path: string, content: string) => ({ name: "write_new_file", arguments: { path, content } });
const edit = (...blocks: string[]) => ({ name: "search_replace", arguments: { blocks: blocks.join("\n") } });
const SUBMIT = [{ name: "harness.submit_candidate", arguments: {} }];
const reply = (calls: object[]): Said => ({ text: JSON.stringify({ say: "ok", tool_calls: calls }) });

export interface WebFaults {
  /** The delete button is first written so that it does nothing. */
  deleteBroken: boolean;
  /** Whether the model fixes it when the final check asks. */
  repairs: boolean;
}

export function webModel(faults: WebFaults = { deleteBroken: false, repairs: true }, plain = false) {
  const deleting = new Set<string>();

  /** Puts the finished features on the page: the shared App file is written by nobody else. */
  const wire = (text: string): Said => {
    if (plain) {
      const all = text.includes("deleteButton");
      return reply([
        edit(
          block(
            "src/main.js",
            'document.querySelector("#app")?.setAttribute("data-ready", "true");',
            [
              'import { mountTodos } from "./add/todos.js";',
              ...(all ? ['import { deleteAll, deleteButton } from "./delete/controls.js";'] : []),
              `mountTodos(document.querySelector("#app"), ${all ? "{ deleteButton, deleteAll }" : "{}"});`,
            ].join("\n"),
          ),
        ),
      ]);
    }
    const withDelete = text.includes("DeleteButton");
    const imports = ['import { Todos } from "./add/Todos";', ...(withDelete ? ['import { DeleteAll, DeleteButton } from "./delete/DeleteControls";'] : [])];
    const use = withDelete ? "      <Todos RowAction={DeleteButton} Footer={DeleteAll} />" : "      <Todos />";
    return reply([
      edit(
        block("src/App.tsx", 'import React from "react";', ['import React from "react";', ...imports].join("\n")),
        block("src/App.tsx", "      <h1>Starter Ready</h1>", `      <h1>To-do</h1>\n${use}`),
      ),
    ]);
  };

  const worker = (request: ModelRequest): Said | undefined => {
    const text = request.text;
    const step = Number([...text.matchAll(/^step (\d+)/gm)].at(-1)?.[1] ?? "1");
    if (text.includes("The finished app was checked and this is wrong")) {
      if (step > 1 || !faults.repairs) return reply(SUBMIT);
      return reply([
        plain
          ? edit(block("src/delete/controls.js", "    // nothing is removed", "    removeItem(items, item);"))
          : edit(block("src/delete/DeleteControls.tsx", DELETES_NOTHING, DELETES)),
      ]);
    }
    if (text.includes("Connect finished features to the app.")) return step > 1 ? reply(SUBMIT) : wire(text);
    // The small fix asked for in chat: one edit, in whichever of the two files it was given.
    if (text.includes("Make only this change")) {
      if (step > 1) return reply(SUBMIT);
      if (plain) {
        return text.includes("src/add/words.js")
          ? reply([edit(block("src/add/words.js", '  return value === "" ? "Add" : value + " add";', '  return value === "" ? "Add task" : value + " add";'))])
          : reply([edit(block("src/add/todos.js", 'textContent = addWord("");', 'textContent = "Add task";'))]);
      }
      return text.includes("src/add/words.ts")
        ? reply([edit(block("src/add/words.ts", '  return value === "" ? "Add" : value + " add";', '  return value === "" ? "Add task" : value + " add";'))])
        : reply([edit(block("src/add/Todos.tsx", '<button type="submit">{addWord("")}</button>', '<button type="submit">Add task</button>'))]);
    }
    // The feature added afterwards.
    if (text.includes("Write only these files: src/footer/note.js, src/main.js.")) {
      if (step > 1) return reply(SUBMIT);
      return reply([
        write("src/footer/note.js", NOTE_JS),
        edit(
          block("src/main.js", 'import { mountTodos } from "./add/todos.js";', 'import { mountTodos } from "./add/todos.js";\nimport { footerNote } from "./footer/note.js";'),
          block(
            "src/main.js",
            'mountTodos(document.querySelector("#app"), { deleteButton, deleteAll });',
            'mountTodos(document.querySelector("#app"), { deleteButton, deleteAll });\ndocument.querySelector("#app").append(Object.assign(document.createElement("footer"), { textContent: footerNote() }));',
          ),
        ),
      ]);
    }
    if (text.includes("Write only these files: src/footer/note.ts, src/App.tsx.")) {
      if (step > 1) return reply(SUBMIT);
      return reply([
        write("src/footer/note.ts", NOTE_TS),
        edit(
          block("src/App.tsx", 'import React from "react";', 'import React from "react";\nimport { footerNote } from "./footer/note";'),
          block("src/App.tsx", "      <h1>To-do</h1>", "      <h1>To-do</h1>\n      <footer>{footerNote()}</footer>"),
        ),
      ]);
    }
    const scope = ([...text.matchAll(/^write scope (.+)$/gm)].at(-1)?.[1] ?? "").split(/[,\s]+/).filter(Boolean);
    const written: Record<string, string> = plain ? {
      ...PLAIN_FILES,
      ...(faults.deleteBroken ? { "src/delete/controls.js": PLAIN_FILES["src/delete/controls.js"]!.replace("    removeItem(items, item);", "    // nothing is removed") } : {}),
    } : {
      "src/add/list.ts": LIST_TS,
      "src/add/Todos.tsx": TODOS_TSX,
      "src/add/words.ts": ADD_WORDS_TS,
      "src/delete/words.ts": DELETE_WORDS_TS,
      "src/delete/remove.ts": REMOVE_TS,
      "src/delete/DeleteControls.tsx": deleteControls(faults.deleteBroken ? DELETES_NOTHING : DELETES),
    };
    const files = scope.filter((file) => written[file] !== undefined);
    if (files.length === 0) return undefined; // contract files: good-model writes them
    return reply(step > 1 ? SUBMIT : files.map((file) => write(file, written[file]!)));
  };

  const answer = (request: ModelRequest): Said | undefined => {
    const { text, role } = request;
    if (role === "worker") return worker(request);
    if (text.includes("You sort one message that a person typed to EF Harness")) {
      const said = request.turns.at(-1) ?? "";
      const small = said.includes("button text");
      return { text: JSON.stringify({ kind: small ? "change" : "add", targets: [], small, question: "" }) };
    }
    if (text.includes("You plan one small feature that is added to an app")) {
      return {
        text: JSON.stringify({
          title: "Note under the list",
          brief: "Show footerNote() in a footer on the page.",
          files: plain ? ["src/footer/note.js", "src/main.js"] : ["src/footer/note.ts", "src/App.tsx"],
          checks: [{ file: plain ? "src/footer/note.js" : "src/footer/note.ts", export: "footerNote", input: [], expected: NOTE, assertion: "footerNote says where the list is saved" }],
        }),
      };
    }
    if (role === "architect") {
      const ids = advertisedRequirementIds(text);
      const half = Math.ceil(ids.length / 2);
      for (const id of ids.slice(half)) deleting.add(id);
      return { text: JSON.stringify(architecture(ids.slice(0, half), ids.slice(half), plain)) };
    }
    if (text.includes("executing oracle-author@1")) {
      const input = jsonTurn(request.turns);
      if (input) return { text: JSON.stringify(oracle(input.requirements, deleting, plain ? "js" : "ts")) };
    }
    if (text.includes("executing feature-planner@1")) {
      const input = jsonTurn(request.turns);
      if (input) {
        const ids = (input.requirements as { id: string }[]).map((requirement) => requirement.id);
        const made = JSON.stringify(input.featureId === DELETE_FEATURE ? deletePlan(ids) : addPlan(ids));
        return { text: plain ? asPlain(made) : made };
      }
    }
    return undefined;
  };
  return { answer, faults };
}

/** The plans name the React files; the plain page has the same ones in JavaScript. */
const asPlain = (plan: string): string =>
  plan
    .replaceAll("src/add/Todos.tsx", "src/add/todos.js")
    .replaceAll("src/delete/DeleteControls.tsx", "src/delete/controls.js")
    .replace(/(src\/[\w/]+)\.ts\b/g, "$1.js")
    .replaceAll('"symbol":"Todos"', '"symbol":"mountTodos"')
    .replaceAll('"symbol":"DeleteButton"', '"symbol":"deleteButton"')
    .replaceAll('"symbol":"DeleteAll"', '"symbol":"deleteAll"');

function oracle(requirements: { id: string; trivial?: boolean }[], deleting: ReadonlySet<string>, extension: string) {
  const cases = [["happy", "Ada"], ["boundary", "a"], ["negative", "not a task"]] as const;
  return {
    schema: "oracle-author@1",
    held_back: requirements
      .filter((requirement) => !requirement.trivial)
      .flatMap((requirement) => {
        const [file, name, result] = deleting.has(requirement.id)
          ? ["delete/remove", "deleteLabel", (given: string) => `Delete ${given}`]
          : ["add/list", "cleanTitle", (given: string) => given];
        return cases.map(([diversity, given]) => ({
          check_id: `sealed-${requirement.id.replace(/[^A-Za-z0-9]+/g, "-")}-${diversity}`,
          requirement_ids: [requirement.id],
          input: given,
          expected: JSON.stringify((result as (value: string) => string)(given)),
          rule_id: null,
          diversity,
          kind: "unit",
          entry_point: `./src/${file as string}.${extension}`,
          export_name: name,
          assertion: `expect(${name as string}(${JSON.stringify(given)})).toBe(${JSON.stringify((result as (value: string) => string)(given))})`,
        }));
      }),
    rubrics: [],
  };
}

function unitCheck(id: string, requirementIds: string[], file: string, exportName: string, expected: string) {
  return {
    id,
    kind: "unit",
    requirement_ids: requirementIds,
    visibility: "visible",
    entry_point: file,
    export_name: exportName,
    example: { input: "x", expected: JSON.stringify(expected), assertion: `expect(${exportName}("x")).toBe(${JSON.stringify(expected)})` },
  };
}

/** A screen check: what must be on the page. */
function screenCheck(id: string, role: string, name: string) {
  return {
    id,
    kind: "ui",
    requirement_ids: [],
    visibility: "visible",
    entry_point: `/ role=${role}[name=${name}]`,
    example: { input: "open the page", expected: name, assertion: `expect(screen.getByRole("${role}", { name: "${name}" })).toBeVisible()` },
  };
}

function task(id: string, goal: string, files: string[], requirements: string[], checks: unknown[], taskType: "leaf" | "feature_integration", exports: string[], wiring: string[] = []) {
  return {
    id,
    goal,
    files,
    touches: ["route"],
    requirements,
    ...(taskType === "leaf" ? { depends_on: [] } : {}),
    level: taskType === "leaf" ? "Junior" : "Senior",
    behaviors: [goal],
    task_type: taskType,
    checks,
    contract_ids: [],
    entity_ids: [],
    ...(taskType === "leaf" ? { exports } : {}),
    // What has to appear in the shared App file, which no feature writes itself.
    ...(wiring.length === 0 ? {} : { wiring_needs: wiring.map((symbol) => ({ kind: "provider", path: files[0]!, symbol })) }),
  };
}

function addPlan(requirements: string[]) {
  const journeyCheck = unitCheck("journey-add", [], "src/add/words.ts", "addWord", "x add");
  return {
    schema: "feature-planner@1",
    tasks: [task("task-list-model", "Keep the list of tasks", ["src/add/list.ts"], requirements, [unitCheck("visible-list", requirements, "src/add/list.ts", "cleanTitle", "x")], "leaf", ["cleanTitle", "load", "save"])],
    wiring_tasks: [],
    journey_check: journeyCheck,
    journey: [
      { do: "goto", path: "/" },
      { do: "fill", target: "label=New task", value: "Buy milk" },
      { do: "click", target: 'role=button[name="Add"]' },
      { do: "expectText", text: "Buy milk" },
      { do: "click", target: "label=Done: Buy milk" },
      { do: "expectText", text: "1 of 1 done" },
      { do: "reload" },
      { do: "expectText", text: "1 of 1 done" },
    ],
    feature_integration: task("add-screen", "Show the list with a form to add and tick off tasks", ["src/add/Todos.tsx", "src/add/words.ts"], [], [journeyCheck, screenCheck("screen-add", "button", "Add")], "feature_integration", [], ["Todos"]),
  };
}

function deletePlan(requirements: string[]) {
  const journeyCheck = unitCheck("journey-delete", [], "src/delete/words.ts", "allWord", "x all");
  return {
    schema: "feature-planner@1",
    tasks: [task("task-delete-model", "Remove one task from the list", ["src/delete/remove.ts"], requirements, [unitCheck("visible-remove", requirements, "src/delete/remove.ts", "deleteLabel", "Delete x")], "leaf", ["deleteLabel", "removeItem"])],
    wiring_tasks: [],
    journey_check: journeyCheck,
    journey: [
      { do: "goto", path: "/" },
      { do: "fill", target: "label=New task", value: "Walk dog" },
      { do: "click", target: 'role=button[name="Add"]' },
      { do: "expectText", text: "Walk dog" },
      { do: "click", target: 'role=button[name="Delete Walk dog"]' },
      { do: "expectText", text: "Nothing to do" },
      { do: "reload" },
      { do: "expectText", text: "Nothing to do" },
    ],
    feature_integration: task("delete-screen", "Add delete buttons to the list", ["src/delete/DeleteControls.tsx", "src/delete/words.ts"], [], [journeyCheck, screenCheck("screen-delete", "button", "Delete all")], "feature_integration", [], ["DeleteButton", "DeleteAll"]),
  };
}

function architecture(adding: readonly string[], removing: readonly string[], plain: boolean) {
  return {
    components: [{ id: "component:web-app", name: "web-app", boundary: "One page that shows and changes the list.", action: "keep" }],
    entities: [],
    contracts: [],
    rules: [],
    conventions: ["All saved state lives in browser-local storage under one name."],
    env_manifest: [],
    risks: [],
    topology: { directories: ["src"], packages: [{ name: "app", path: ".", runtime: "browser" }] },
    stack: plain
      ? [{ name: "HTML", version: "5", boundary: "The page." }, { name: "JavaScript", version: "ES2022", boundary: "All code." }]
      : [{ name: "React", version: "18", boundary: "The page." }, { name: "Vite", version: "5", boundary: "Dev server and build." }, { name: "TypeScript", version: "5", boundary: "All code." }],
    auth: { model: "local-profile", tenant: "single-browser", session: "Local browser state with no remote login.", contract_id: "contract:auth-session" },
    feature_map: [
      { id: ADD_FEATURE, title: "Add and tick off tasks", depends_on: [], requirements: adding, owns: [] },
      { id: DELETE_FEATURE, title: "Delete tasks", depends_on: [ADD_FEATURE], requirements: removing, owns: [] },
    ],
    seams: [],
    diagrams: [
      { id: "diagram:context", kind: "context", source: "flowchart LR\n  Person --> App[To-do page]" },
      { id: "diagram:data-flow", kind: "data_flow", source: "flowchart TD\n  Page --> Store[(Local storage)]" },
    ],
    adrs: [],
    events: [],
    routes: [{ kind: "page_route", value: "/", owner: ADD_FEATURE }],
    error_envelope: "The page keeps the list unchanged when saving fails.",
    response_convention: "Functions return plain values.",
    rewrites: [],
  };
}

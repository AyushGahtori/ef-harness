import type { BenchmarkApp } from "../types.js";

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Quick Tasks</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="shell">
    <header>
      <h1>Quick Tasks</h1>
      <p id="remaining-count" aria-live="polite">0 items left</p>
    </header>
    <form id="todo-form">
      <label for="task-input">New task</label>
      <div class="row">
        <input id="task-input" name="title" type="text" placeholder="What needs doing?" autocomplete="off" />
        <button type="submit">Add task</button>
      </div>
      <p id="form-error" role="alert" class="error" hidden></p>
    </form>
    <nav class="filters" aria-label="Filter tasks">
      <button type="button" data-filter="all" aria-pressed="true">All</button>
      <button type="button" data-filter="active" aria-pressed="false">Active</button>
      <button type="button" data-filter="completed" aria-pressed="false">Completed</button>
    </nav>
    <ul id="todo-list" class="list"></ul>
  </main>
  <script type="module" src="./app.js"></script>
</body>
</html>
`;

const STYLES_CSS = `* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, sans-serif; background: #f7f7f8; color: #1a1a1f; }
.shell { max-width: 560px; margin: 24px auto; padding: 20px; background: #fff; border-radius: 10px; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }
.row { display: flex; gap: 8px; margin-top: 6px; }
input[type="text"] { flex: 1; min-width: 0; padding: 8px 10px; border: 1px solid #ccc; border-radius: 6px; }
button { padding: 8px 12px; border: 1px solid #ccc; border-radius: 6px; background: #fff; cursor: pointer; }
.filters { display: flex; gap: 8px; margin: 16px 0; }
.filters button[aria-pressed="true"] { background: #1a1a1f; color: #fff; border-color: #1a1a1f; }
.list { list-style: none; padding: 0; margin: 0; }
.list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-bottom: 1px solid #eee; }
.list li.done span { text-decoration: line-through; color: #666; }
.error { color: #b00020; font-size: 0.9rem; margin: 6px 0 0; }
`;

const TODO_LOGIC_JS = `export function addTodo(items, rawTitle) {
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (title.length === 0) {
    throw new Error("Task title is required");
  }
  const nextId = items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  return [...items, { id: nextId, title, done: false }];
}

export function toggleTodo(items, id) {
  return items.map((item) => (item.id === id ? { ...item, done: !item.done } : item));
}

export function deleteTodo(items, id) {
  return items.filter((item) => item.id !== id);
}

export function filterTodos(items, mode) {
  if (mode === "active") return items.filter((item) => !item.done);
  if (mode === "completed") return items.filter((item) => item.done);
  return [...items];
}

export function countRemaining(items) {
  if (!Array.isArray(items)) return 0;
  return items.filter((item) => !item.done).length;
}
`;

const APP_JS = `import { addTodo, toggleTodo, deleteTodo, filterTodos, countRemaining } from "./src/todo-logic.js";

const STORAGE_KEY = "quick_tasks_v1";

function loadTodos() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error("Failed to load tasks", error);
    return [];
  }
}

function saveTodos(items) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

let todos = loadTodos();
let activeFilter = "all";

const form = document.getElementById("todo-form");
const input = document.getElementById("task-input");
const list = document.getElementById("todo-list");
const remaining = document.getElementById("remaining-count");
const errorBox = document.getElementById("form-error");
const filterButtons = [...document.querySelectorAll(".filters button")];

function showError(message) {
  if (!errorBox) return;
  if (!message) {
    errorBox.hidden = true;
    errorBox.textContent = "";
    return;
  }
  errorBox.hidden = false;
  errorBox.textContent = message;
}

function render() {
  const left = countRemaining(todos);
  remaining.textContent = left === 1 ? "1 item left" : String(left) + " items left";
  for (const btn of filterButtons) {
    btn.setAttribute("aria-pressed", String(btn.dataset.filter === activeFilter));
  }
  const visible = filterTodos(todos, activeFilter);
  list.replaceChildren();
  for (const item of visible) {
    const li = document.createElement("li");
    if (item.done) li.className = "done";

    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(item.done);
    checkbox.setAttribute("aria-label", "Toggle " + item.title);
    checkbox.addEventListener("change", () => {
      todos = toggleTodo(todos, item.id);
      saveTodos(todos);
      render();
    });

    const span = document.createElement("span");
    span.textContent = item.title;
    label.append(checkbox, " ", span);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.textContent = "Delete";
    removeBtn.setAttribute("aria-label", "Delete " + item.title);
    removeBtn.addEventListener("click", () => {
      todos = deleteTodo(todos, item.id);
      saveTodos(todos);
      render();
    });

    li.append(label, removeBtn);
    list.append(li);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    todos = addTodo(todos, input.value);
    saveTodos(todos);
    input.value = "";
    showError("");
    render();
  } catch (error) {
    showError(error instanceof Error ? error.message : "Could not add task");
  }
});

for (const btn of filterButtons) {
  btn.addEventListener("click", () => {
    activeFilter = btn.dataset.filter || "all";
    render();
  });
}

render();
`;

export const staticTodoApp: BenchmarkApp = {
  id: "01-static-todo",
  name: "Static HTML/JS To-Do List",
  projectKind: "web_saas",
  description: "Plain HTML/CSS/ESM to-do list with localStorage persistence and filters.",
  deps: [],
  baseFiles: {
    "README.md": "# Quick Tasks\n",
  },
  files: {
    "index.html": INDEX_HTML,
    "styles.css": STYLES_CSS,
    "src/todo-logic.js": TODO_LOGIC_JS,
    "app.js": APP_JS,
  },
  features: [
    {
      id: "F-TodoCrud",
      title: "Add, complete and persist tasks",
      requirements: [
        { id: "REQ-todo-add", title: "Add task", text: "Users can add a non-empty task and see it survive reload." },
        { id: "REQ-todo-toggle", title: "Toggle and delete", text: "Users can complete or delete tasks." },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=New task", value: "Buy milk" },
        { do: "click", target: "role=button[name=Add task]" },
        { do: "expectText", text: "Buy milk" },
        { do: "reload" },
        { do: "expectText", text: "Buy milk" },
      ],
    },
    {
      id: "F-TodoFilter",
      title: "Filter tasks and count remaining",
      requirements: [
        { id: "REQ-todo-count", title: "Remaining count", text: "Display the accurate count of incomplete tasks." },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=New task", value: "Walk dog" },
        { do: "click", target: "role=button[name=Add task]" },
        { do: "expectText", text: "1 item left" },
      ],
    },
  ],
  tasks: [
    {
      id: "T-todo-logic",
      featureId: "F-TodoCrud",
      title: "Implement pure todo list operations",
      writeScope: ["src/todo-logic.js"],
      touches: ["interactive_ui"],
      exports: ["addTodo", "toggleTodo", "deleteTodo", "filterTodos", "countRemaining"],
      requirementIds: ["REQ-todo-add", "REQ-todo-toggle"],
      taskType: "leaf",
    },
    {
      id: "T-todo-ui",
      featureId: "F-TodoFilter",
      title: "Build todo HTML page, styles and DOM wiring",
      writeScope: ["index.html", "styles.css", "app.js"],
      touches: ["interactive_ui"],
      exports: [],
      requirementIds: ["REQ-todo-count"],
      dependsOn: ["T-todo-logic"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-todo-add-visible",
      featureId: "F-TodoCrud",
      requirementIds: ["REQ-todo-add"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/todo-logic.js",
      exportName: "addTodo",
      input: JSON.stringify([[], "Read book"]),
      expected: JSON.stringify([{ id: 1, title: "Read book", done: false }]),
      assertion: 'expect(addTodo([], "Read book")).toEqual([{ id: 1, title: "Read book", done: false }])',
    },
    {
      id: "chk-todo-count-sealed",
      featureId: "F-TodoFilter",
      requirementIds: ["REQ-todo-count"],
      visibility: "held_back",
      diversity: "happy",
      kind: "unit",
      entryPoint: "src/todo-logic.js",
      exportName: "countRemaining",
      input: JSON.stringify([[{ id: 1, title: "A", done: false }, { id: 2, title: "B", done: true }, { id: 3, title: "C", done: false }]]),
      expected: "2",
      assertion: "expect(countRemaining(items)).toBe(2)",
    },
    {
      id: "chk-todo-ui",
      featureId: "F-TodoCrud",
      requirementIds: ["REQ-todo-add"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Add task]",
      input: "",
      expected: "Quick Tasks",
      assertion: 'expect(screen.getByRole("button", { name: "Add task" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=New task", value: "Buy milk" },
        { do: "click", target: "role=button[name=Add task]" },
        { do: "expectText", text: "Buy milk" },
        { do: "reload" },
        { do: "expectText", text: "Buy milk" },
      ],
    },
    {
      id: "chk-todo-filter-journey",
      featureId: "F-TodoFilter",
      requirementIds: ["REQ-todo-count"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Active]",
      input: "",
      expected: "0 items left",
      assertion: 'expect(screen.getByRole("button", { name: "Active" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "fill", target: "label=New task", value: "Walk dog" },
        { do: "click", target: "role=button[name=Add task]" },
        { do: "expectText", text: "1 item left" },
      ],
    },
  ],
};

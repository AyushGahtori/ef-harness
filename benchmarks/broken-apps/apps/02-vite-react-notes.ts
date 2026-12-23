import type { BenchmarkApp } from "../types.js";

const PACKAGE_JSON = JSON.stringify(
  {
    name: "field-notes",
    private: true,
    type: "module",
    scripts: {
      dev: "node ./node_modules/vite/bin/vite.js --host 127.0.0.1",
      build: "node ./node_modules/vite/bin/vite.js build",
      start: "node ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --strictPort",
      typecheck: "node ./node_modules/typescript/bin/tsc --noEmit",
    },
    dependencies: {
      react: "^19.0.0",
      "react-dom": "^19.0.0",
    },
    devDependencies: {
      typescript: "^5.8.0",
      vite: "^8.0.0",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
    },
  },
  null,
  2,
) + "\n";

const TSCONFIG_JSON = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      lib: ["ES2022", "DOM", "DOM.Iterable"],
    },
    include: ["src"],
  },
  null,
  2,
) + "\n";

const VITE_CONFIG_MJS = `import { defineConfig } from "vite";

const port = Number(process.env.PORT) || 5173;

export default defineConfig({
  server: { host: "127.0.0.1", port, strictPort: true },
  preview: { host: "127.0.0.1", port, strictPort: true },
});
`;

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Field Notes</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
`;

const STORE_TS = `export interface NoteItem {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly category: string;
  readonly updatedAt: number;
}

export interface NotesStats {
  readonly totalNotes: number;
  readonly totalWords: number;
  readonly averageWords: number;
  readonly byCategory: Readonly<Record<string, number>>;
}

const STORAGE_KEY = "field_notes_v1";

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\\s+/).length;
}

export function createNote(title: string, body: string, category = "general"): NoteItem {
  const cleanTitle = title.trim();
  if (cleanTitle.length === 0) {
    throw new Error("Note title cannot be empty");
  }
  return {
    id: \`note-\${Date.now()}-\${Math.random().toString(36).slice(2, 7)}\`,
    title: cleanTitle,
    body: body.trim(),
    category: category.trim() || "general",
    updatedAt: Date.now(),
  };
}

export function computeStats(notes: readonly NoteItem[]): NotesStats {
  const totalNotes = notes.length;
  let totalWords = 0;
  const byCategory: Record<string, number> = {};
  for (const note of notes) {
    totalWords += countWords(note.body);
    byCategory[note.category] = (byCategory[note.category] ?? 0) + 1;
  }
  const averageWords = totalNotes === 0 ? 0 : Math.round(totalWords / totalNotes);
  return { totalNotes, totalWords, averageWords, byCategory };
}

export function loadNotes(): NoteItem[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NoteItem[]) : [];
  } catch (error) {
    console.error("Could not load notes", error);
    return [];
  }
}

export function saveNotes(notes: readonly NoteItem[]): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
}
`;

const LIST_SCREEN_TSX = `import type { NoteItem } from "../store";

interface ListScreenProps {
  readonly notes: readonly NoteItem[];
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onNew: () => void;
  readonly onSelect: (id: string) => void;
  readonly onDelete: (id: string) => void;
}

export function ListScreen({ notes, query, onQueryChange, onNew, onSelect, onDelete }: ListScreenProps) {
  const lowered = query.trim().toLowerCase();
  const filtered = lowered
    ? notes.filter((n) => n.title.toLowerCase().includes(lowered) || n.body.toLowerCase().includes(lowered))
    : notes;

  return (
    <section>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <label htmlFor="note-search" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
          Search notes
        </label>
        <input
          id="note-search"
          type="search"
          aria-label="Search notes"
          placeholder="Search notes..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          style={{ flex: 1, minWidth: 160, padding: 8 }}
        />
        <button type="button" onClick={onNew}>New note</button>
      </div>
      {filtered.length === 0 ? (
        <p>No notes saved yet.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {filtered.map((note) => (
            <li key={note.id} style={{ borderBottom: "1px solid #e5e5e5", padding: "10px 0", display: "flex", justifyContent: "space-between", gap: 8 }}>
              <button type="button" onClick={() => onSelect(note.id)} style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}>
                <strong>{note.title}</strong>
                <div style={{ fontSize: 13, color: "#555" }}>{note.category}</div>
              </button>
              <button type="button" onClick={() => onDelete(note.id)}>Delete</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
`;

const EDITOR_SCREEN_TSX = `import { useState, type FormEvent } from "react";
import type { NoteItem } from "../store";

interface EditorScreenProps {
  readonly initial: NoteItem | null;
  readonly onSave: (title: string, body: string, category: string) => void;
  readonly onCancel: () => void;
}

export function EditorScreen({ initial, onSave, onCancel }: EditorScreenProps) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [category, setCategory] = useState(initial?.category ?? "general");
  const [error, setError] = useState("");

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (title.trim().length === 0) {
      setError("Title is required");
      return;
    }
    setError("");
    onSave(title, body, category);
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: "grid", gap: 10 }}>
      <h2>{initial ? "Edit note" : "New note"}</h2>
      <div>
        <label htmlFor="note-title">Title</label>
        <input id="note-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%", padding: 8 }} />
      </div>
      <div>
        <label htmlFor="note-category">Category</label>
        <select id="note-category" value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: "100%", padding: 8 }}>
          <option value="general">General</option>
          <option value="work">Work</option>
          <option value="ideas">Ideas</option>
        </select>
      </div>
      <div>
        <label htmlFor="note-body">Body</label>
        <textarea id="note-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} style={{ width: "100%", padding: 8 }} />
      </div>
      {error && <p role="alert" style={{ color: "#b00020" }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit">Save note</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
`;

const STATS_SCREEN_TSX = `import { computeStats, type NoteItem } from "../store";

interface StatsScreenProps {
  readonly notes: readonly NoteItem[];
}

export function StatsScreen({ notes }: StatsScreenProps) {
  const stats = computeStats(notes);
  const categories = Object.entries(stats.byCategory);

  return (
    <section>
      <h2>Reading stats</h2>
      <p>{stats.totalNotes} {stats.totalNotes === 1 ? "note" : "notes"} total</p>
      <p>{stats.totalWords} words written</p>
      <p>Average {stats.averageWords} words per note</p>
      {categories.length > 0 && (
        <ul>
          {categories.map(([name, count]) => (
            <li key={name}>{name}: {count}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
`;

const APP_TSX = `import { useEffect, useState } from "react";
import { createNote, loadNotes, saveNotes, type NoteItem } from "./store";
import { ListScreen } from "./screens/ListScreen";
import { EditorScreen } from "./screens/EditorScreen";
import { StatsScreen } from "./screens/StatsScreen";

type Screen = "list" | "editor" | "stats";

export function App() {
  const [notes, setNotes] = useState<NoteItem[]>(() => loadNotes());
  const [screen, setScreen] = useState<Screen>("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    saveNotes(notes);
  }, [notes]);

  const activeNote = editingId === null ? null : (notes.find((n) => n.id === editingId) ?? null);

  function handleSave(title: string, body: string, category: string) {
    if (editingId !== null) {
      setNotes((prev) => prev.map((n) => (n.id === editingId ? { ...n, title: title.trim(), body: body.trim(), category, updatedAt: Date.now() } : n)));
    } else {
      const created = createNote(title, body, category);
      setNotes((prev) => [created, ...prev]);
    }
    setEditingId(null);
    setScreen("list");
  }

  return (
    <main style={{ maxWidth: 640, margin: "24px auto", padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>Field Notes</h1>
        <nav aria-label="Screens" style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => { setEditingId(null); setScreen("list"); }}>Notes</button>
          <button type="button" onClick={() => setScreen("stats")}>Stats</button>
        </nav>
      </header>
      {screen === "list" && (
        <ListScreen
          notes={notes}
          query={query}
          onQueryChange={setQuery}
          onNew={() => { setEditingId(null); setScreen("editor"); }}
          onSelect={(id) => { setEditingId(id); setScreen("editor"); }}
          onDelete={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}
        />
      )}
      {screen === "editor" && (
        <EditorScreen
          initial={activeNote}
          onSave={handleSave}
          onCancel={() => { setEditingId(null); setScreen("list"); }}
        />
      )}
      {screen === "stats" && <StatsScreen notes={notes} />}
    </main>
  );
}
`;

const MAIN_TSX = `import { createRoot } from "react-dom/client";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
`;

export const viteReactNotesApp: BenchmarkApp = {
  id: "02-vite-react-notes",
  name: "Vite + React Multi-Screen Notes",
  projectKind: "web_saas",
  description: "Vite + React + TypeScript app with list, editor, and stats screens and localStorage persistence.",
  deps: ["vite", "react", "react-dom", "typescript", "@types/react", "@types/react-dom", "@types/node"],
  baseFiles: {
    "README.md": "# Field Notes\n",
  },
  files: {
    "package.json": PACKAGE_JSON,
    "tsconfig.json": TSCONFIG_JSON,
    "vite.config.mjs": VITE_CONFIG_MJS,
    "index.html": INDEX_HTML,
    ".env.example": "PORT=5173\n",
    "src/store.ts": STORE_TS,
    "src/screens/ListScreen.tsx": LIST_SCREEN_TSX,
    "src/screens/EditorScreen.tsx": EDITOR_SCREEN_TSX,
    "src/screens/StatsScreen.tsx": STATS_SCREEN_TSX,
    "src/App.tsx": APP_TSX,
    "src/main.tsx": MAIN_TSX,
  },
  features: [
    {
      id: "F-NotesCrud",
      title: "Create, view and persist notes",
      requirements: [
        { id: "REQ-notes-create", title: "Create note", text: "Users can create a note and see it after reloading." },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "click", target: "role=button[name=New note]" },
        { do: "fill", target: "label=Title", value: "Architecture plan" },
        { do: "fill", target: "label=Body", value: "One two three four" },
        { do: "click", target: "role=button[name=Save note]" },
        { do: "expectText", text: "Architecture plan" },
        { do: "reload" },
        { do: "expectText", text: "Architecture plan" },
      ],
    },
    {
      id: "F-NotesStats",
      title: "Show note reading statistics",
      requirements: [
        { id: "REQ-notes-stats", title: "Word count stats", text: "Stats screen shows total notes and accurate word count." },
      ],
      journey: [
        { do: "goto", path: "/" },
        { do: "click", target: "role=button[name=New note]" },
        { do: "fill", target: "label=Title", value: "Draft" },
        { do: "fill", target: "label=Body", value: "alpha beta gamma" },
        { do: "click", target: "role=button[name=Save note]" },
        { do: "click", target: "role=button[name=Stats]" },
        { do: "expectText", text: "3 words written" },
      ],
    },
  ],
  tasks: [
    {
      id: "T-notes-store",
      featureId: "F-NotesStats",
      title: "Implement notes data model, stats and localStorage helpers",
      writeScope: ["src/store.ts"],
      touches: ["interactive_ui"],
      exports: ["countWords", "createNote", "computeStats", "loadNotes", "saveNotes"],
      requirementIds: ["REQ-notes-stats"],
      taskType: "leaf",
    },
    {
      id: "T-notes-ui",
      featureId: "F-NotesCrud",
      title: "Build React screens and navigation",
      writeScope: [
        "package.json",
        "tsconfig.json",
        "vite.config.mjs",
        "index.html",
        ".env.example",
        "src/screens/ListScreen.tsx",
        "src/screens/EditorScreen.tsx",
        "src/screens/StatsScreen.tsx",
        "src/App.tsx",
        "src/main.tsx",
      ],
      touches: ["interactive_ui"],
      exports: ["App"],
      requirementIds: ["REQ-notes-create"],
      dependsOn: ["T-notes-store"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-notes-words-visible",
      featureId: "F-NotesStats",
      requirementIds: ["REQ-notes-stats"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/store.ts",
      exportName: "countWords",
      input: JSON.stringify(["hello world today"]),
      expected: "3",
      assertion: 'expect(countWords("hello world today")).toBe(3)',
    },
    {
      id: "chk-notes-stats-sealed",
      featureId: "F-NotesStats",
      requirementIds: ["REQ-notes-stats"],
      visibility: "held_back",
      diversity: "boundary",
      kind: "unit",
      entryPoint: "src/store.ts",
      exportName: "computeStats",
      input: JSON.stringify([[]]),
      expected: JSON.stringify({ totalNotes: 0, totalWords: 0, averageWords: 0, byCategory: {} }),
      assertion: "expect(computeStats([])).toEqual({ totalNotes: 0, totalWords: 0, averageWords: 0, byCategory: {} })",
    },
    {
      id: "chk-notes-ui",
      featureId: "F-NotesCrud",
      requirementIds: ["REQ-notes-create"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=New note]",
      input: "",
      expected: "Field Notes",
      assertion: 'expect(screen.getByRole("button", { name: "New note" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "click", target: "role=button[name=New note]" },
        { do: "fill", target: "label=Title", value: "Architecture plan" },
        { do: "fill", target: "label=Body", value: "One two three four" },
        { do: "click", target: "role=button[name=Save note]" },
        { do: "expectText", text: "Architecture plan" },
        { do: "reload" },
        { do: "expectText", text: "Architecture plan" },
      ],
    },
    {
      id: "chk-notes-stats-journey",
      featureId: "F-NotesStats",
      requirementIds: ["REQ-notes-stats"],
      visibility: "visible",
      kind: "ui",
      entryPoint: "/ role=button[name=Stats]",
      input: "",
      expected: "Field Notes",
      assertion: 'expect(screen.getByRole("button", { name: "Stats" })).toBeVisible()',
      gate: "feature_journey",
      journeySteps: [
        { do: "goto", path: "/" },
        { do: "click", target: "role=button[name=New note]" },
        { do: "fill", target: "label=Title", value: "Draft" },
        { do: "fill", target: "label=Body", value: "alpha beta gamma" },
        { do: "click", target: "role=button[name=Save note]" },
        { do: "click", target: "role=button[name=Stats]" },
        { do: "expectText", text: "3 words written" },
      ],
    },
  ],
};

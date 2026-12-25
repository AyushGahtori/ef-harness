// Writes a new app the way EF's first setup does, plus one small saved thing (a list of notes), into the given folder.
// Used to try the app's start file for real. Needs the built planner package.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = (file) => import(new URL(`file:///${path.join(root, "packages", "planner", "dist", "phase0", file).replaceAll("\\", "/")}`).href);
const { filesForTask } = await load("foundation-files.js");
const { plannedDatabaseFiles } = await load("worker.js");
const { appFiles } = await load("start-files.js");

const app = path.resolve(process.argv[2] ?? "starter-app");
const write = (file, text) => {
  const full = path.join(app, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};

const stack = "TypeScript 5, React 18, Vite 5, SQLite 3";
for (const id of ["P0.1", "P0.2"]) for (const [file, text] of Object.entries(filesForTask(id, "web_saas", stack))) write(file, text);
write(".ef-harness/plans/schema.sql", "CREATE TABLE IF NOT EXISTS notes (\n  id INTEGER PRIMARY KEY,\n  text TEXT NOT NULL\n);\n");
for (const [file, text] of Object.entries(plannedDatabaseFiles(app))) write(file, text);
write("pnpm-lock.yaml", 'lockfileVersion: "9.0"\n');
write("src/server.ts", `import type { IncomingMessage, ServerResponse } from "node:http";
import { getDatabase } from "./db/database.ts";
import { ok } from "./http/envelope.ts";
import { answer, serve, type Route } from "./http/router.ts";

export const routes: readonly Route[] = [
  { method: "GET", path: "/api/notes", handler: async () => ok(getDatabase().prepare("SELECT text FROM notes ORDER BY id").all()) },
  {
    method: "POST",
    path: "/api/notes",
    handler: async (request: Request) => {
      const { text } = (await request.json()) as { text: string };
      getDatabase().prepare("INSERT INTO notes(text) VALUES (?)").run(text);
      return ok(text, 201);
    },
  },
];

export const handle = (request: Request): Promise<Response> => answer(routes, request);

export async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await serve(routes, request, response);
}
`);
for (const [file, text] of Object.entries(appFiles({ othersCanOpen: false, database: true }))) write(file, text);
console.log(app);

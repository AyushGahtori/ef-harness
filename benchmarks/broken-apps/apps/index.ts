import type { BenchmarkApp } from "../types.js";
import { staticTodoApp } from "./01-static-todo.js";
import { viteReactNotesApp } from "./02-vite-react-notes.js";
import { expressSqliteApp } from "./03-express-sqlite.js";
import { fullstackAuthApp } from "./04-fullstack-auth.js";
import { cliToolApp } from "./05-cli-tool.js";
import { formUploadApp } from "./06-form-upload.js";

export const BENCHMARK_APPS: readonly BenchmarkApp[] = [
  staticTodoApp,
  viteReactNotesApp,
  expressSqliteApp,
  fullstackAuthApp,
  cliToolApp,
  formUploadApp,
];

export const BENCHMARK_APP_BY_ID: ReadonlyMap<string, BenchmarkApp> = new Map(
  BENCHMARK_APPS.map((app) => [app.id, app]),
);

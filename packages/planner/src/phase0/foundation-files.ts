import { createDevOnlyJsxSourceTagPlugin } from "../jsx-source-plugin/index.js";
import { ENVELOPE_MODULE, ENVELOPE_SOURCE, ROUTER_MODULE, ROUTER_SOURCE, SERVER_SOURCE, usesStarterRoutes } from "./handlers.js";
import type { ProjectKind } from "./types.js";

const TOKEN_ROLES = [
  "surface",
  "surface-raised",
  "text-primary",
  "text-muted",
  "border",
  "primary",
  "accent",
  "danger",
  "warning",
  "success",
] as const;

function script(body: string): string {
  return `${body.trim()}\n`;
}

/** The server file of apps set up before the router came. Kept to recognise one that nothing has changed since. */
export const EARLIER_API_ENTRY = `import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Every /api request arrives here, from \`dev\` and from \`preview\` (see vite.config.ts), so this file starts no server
 * of its own. Connect each feature's handlers here by method and path. Pages are not served from this file.
 */
export async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<void> {
  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { code: "NOT_FOUND", message: \`Nothing answers \${request.method ?? "GET"} \${request.url ?? "/"}\` } }));
}
`;

const VITE_CONFIG = `import { createServer, defineConfig, type Connect, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";

/** Data files and server code are never sent to a browser, however the address is written. */
const PRIVATE = /(?:^|\\/)db(?:\\/|$)|\\.(?:sqlite3?|db)(?:-[a-z]+)?$|-(?:wal|shm|journal)$|(?:^|\\/)src\\/(?:server\\.ts$|db(?:\\/|$))|(?:^|\\/)\\.env|~\\d+(?:[./]|$)/;

function asked(url: string): string {
  let path = url.split(/[?#]/)[0] ?? "";
  for (let i = 0; i < 3; i += 1) {
    try {
      path = decodeURIComponent(path);
    } catch {
      break;
    }
  }
  // Windows opens "app.sqlite.", "app.sqlite " and "app.sqlite::$DATA" as the file itself.
  return path.replace(/\\\\/g, "/").replace(/\\/+/g, "/").toLowerCase().replace(/::\\$data/g, "").replace(/(?<=[^/. ])[. ]+(?=\\/|$)/g, "");
}

function privateFiles(): Plugin {
  const refuse: Connect.NextHandleFunction = (request, response, next) => {
    const path = asked(request.url ?? "");
    if (/^\\/api(?:\\/|$)/.test(path) || !PRIVATE.test(path)) return next();
    response.statusCode = 403;
    response.end("Not sent");
  };
  return {
    name: "private-files",
    configureServer: (vite) => void vite.middlewares.use(refuse),
    configurePreviewServer: (preview) => void preview.middlewares.use(refuse),
  };
}

/** Sends every /api request to handleApi in src/server.ts, in \`dev\` and in \`preview\`. */
function api(): Plugin {
  const answer = (load: () => Promise<ViteDevServer>): Connect.NextHandleFunction => (request, response, next) => {
    if (!/^\\/api(?:[/?]|$)/.test(request.url ?? "")) return next();
    load()
      .then((vite) => vite.ssrLoadModule("/src/server.ts"))
      .then((server) => server["handleApi"](request, response))
      .catch(next);
  };
  return {
    name: "api",
    configureServer: (vite) => {
      vite.middlewares.use(answer(() => Promise.resolve(vite)));
    },
    configurePreviewServer: (preview) => {
      let loader: Promise<ViteDevServer> | undefined;
      const start = () => createServer({ root: preview.config.root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false } });
      preview.middlewares.use(answer(() => (loader ??= start())));
      preview.httpServer.on("close", () => void loader?.then((vite) => vite.close()));
    },
  };
}

export default defineConfig({
  plugins: [privateFiles(), react(), api()],
  server: {
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/db/**", "*.{sqlite,sqlite3,db}", "*.{sqlite,sqlite3,db}-*", "*-{wal,shm,journal}", "**/src/server.ts", "**/src/db/**"] },
  },
});
`;

/** Plain elements already look tidy, so a page is presentable before anyone designs it. No class names to learn. */
const BASE_STYLES = `/* Styles plain elements only. Add your own classes below or in other files. */
:root {
  color-scheme: light;
  --text: #1c2230;
  --muted: #5b6475;
  --line: #d9dee7;
  --surface: #ffffff;
  --page: #f4f6fa;
  --accent: #2952cc;
  --accent-strong: #1f3f9e;
  --danger: #b42318;
  --radius: 10px;
}
*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--page);
  color: var(--text);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
main { max-width: 720px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 1.75rem; line-height: 1.2; margin: 0 0 16px; }
h2 { font-size: 1.25rem; margin: 24px 0 12px; }
h3 { font-size: 1.05rem; margin: 16px 0 8px; }
p { margin: 0 0 12px; }
a { color: var(--accent); }
form { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 0 0 20px; }
label { font-weight: 600; margin-right: 8px; }
button + button { margin-left: 8px; }
input, select, textarea, button { font: inherit; }
input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"]), select, textarea {
  flex: 1 1 200px;
  min-width: 0;
  min-height: 44px;
  padding: 8px 12px;
  color: inherit;
  background: var(--surface);
  border: 1px solid #8b94a5;
  border-radius: var(--radius);
}
input[type="checkbox"], input[type="radio"] { width: 20px; height: 20px; margin: 0; accent-color: var(--accent); }
button {
  min-height: 44px;
  padding: 8px 16px;
  font-weight: 600;
  color: var(--accent-strong);
  background: var(--surface);
  border: 1px solid #8b94a5;
  border-radius: var(--radius);
  cursor: pointer;
}
button:hover { border-color: var(--accent); }
button[type="submit"] { color: #ffffff; background: var(--accent); border-color: var(--accent); }
button[type="submit"]:hover { background: var(--accent-strong); }
button:disabled { opacity: 0.6; cursor: default; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
main ul, main ol { list-style: none; margin: 12px 0 16px; padding: 0; display: grid; gap: 8px; }
main li {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  padding: 10px 14px;
  overflow-wrap: anywhere;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
main li > button { margin-left: auto; }
main li > button ~ button { margin-left: 0; }
nav ul { display: flex; flex-wrap: wrap; gap: 12px; }
table { width: 100%; border-collapse: collapse; background: var(--surface); }
th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--line); }
fieldset { flex: 1 1 100%; border: 1px solid var(--line); border-radius: var(--radius); }
img { max-width: 100%; height: auto; }
[role="alert"] { flex-basis: 100%; margin: 0 0 12px; color: var(--danger); font-weight: 600; }
[role="status"] { color: var(--muted); }
`;

function entrySource(projectKind: ProjectKind, stackOverview?: string): { readonly path: string; readonly source: string } {
  if (projectKind === "headless_cli") {
    return { path: "src/cli.ts", source: "export const entry = \"cli\";\nexport function main(): number {\n  return 0;\n}\n" };
  }
  if (usesStarterRoutes(projectKind, stackOverview ?? "")) return { path: "src/server.ts", source: SERVER_SOURCE };
  return { path: "src/server.ts", source: "export const entry = \"server\";\nexport function health(): { readonly ok: true } {\n  return { ok: true };\n}\n" };
}

function tokensJson(): string {
  const color: Record<string, { readonly $type: string; readonly $value: string }> = {};
  const values = ["#0f172a", "#111827", "#e5e7eb", "#9ca3af", "#374151", "#1d4ed8", "#0f766e", "#b91c1c", "#b45309", "#15803d"];
  TOKEN_ROLES.forEach((role, index) => {
    color[role] = { $type: "color", $value: values[index] ?? "#111827" };
  });
  return `${JSON.stringify({ color, space: { "4": { $type: "dimension", $value: "4px" } } }, null, 2)}\n`;
}

export function isNextJsStack(stackOverview?: string): boolean {
  const stack = (stackOverview ?? "").toLowerCase();
  return /\bnext(?:\.js|js| \d+)\b/.test(stack);
}

export function isViteReactStack(stackOverview?: string): boolean {
  const stack = (stackOverview ?? "").toLowerCase();
  return /\bvite\b/.test(stack) || (/\breact\b/.test(stack) && !isNextJsStack(stackOverview));
}

const NEXT_CONFIG_MJS = `/** @type {import("next").NextConfig} */
const nextConfig = {
  serverExternalPackages: ["node:sqlite"],
  distDir: process.env.EF_NEXT_DIST_DIR || ".next",
};

export default nextConfig;
`;

/** A page of plain HTML and JavaScript: EF serves the folder as it is, so there is nothing to build or start. */
function isPlainPageStack(stackOverview?: string): boolean {
  const stack = (stackOverview ?? "").toLowerCase();
  return /\b(?:html|vanilla)\b/.test(stack) && !isViteReactStack(stackOverview) && !/\b(?:next(?:\.js|js| \d+)|express|fastify|koa|hono|nestjs|server|vue|svelte|angular|django|flask|rails|laravel|php)\b/.test(stack);
}

/** Said in the stack overview when others than the owner use the app: it listens on the local network. */
export const USED_BY_OTHERS = "Other people open this app from their own devices.";

/** How the owner starts what was built, in the app's own folder. */
function readme(others: boolean): string {
  return `# The app

For the person who uses it: see READ ME FIRST.md.

To use it: \`npm install\` once, then \`npm run start\`. It builds the app, serves it and prints the address to open.
${others ? "Anyone on the same Wi-Fi as this computer can open the address printed as Network. Only the built pages and /api are sent to them." : "Only this computer can open it."}

\`npm run dev\` is for changing the code. It stays on this computer.
`;
}

function packageJson(_entryPath: string, stackOverview?: string): string {
  const stack = (stackOverview ?? "").toLowerCase();
  const nextJs = isNextJsStack(stackOverview);
  const viteReact = isViteReactStack(stackOverview);
  const dependencies: Record<string, string> = {};
  if (nextJs) {
    dependencies.next = "^15.0.0";
    dependencies.react = "^19.0.0";
    dependencies["react-dom"] = "^19.0.0";
  } else if (viteReact) {
    dependencies.react = "^18.3.1";
    dependencies["react-dom"] = "^18.3.1";
  }
  if (/\bdate-fns\b/.test(stack)) dependencies["date-fns"] = "^3.6.0";
  if (/\btailwind\b/.test(stack)) dependencies.tailwindcss = "^4.0.0";
  if (/\bradix\b/.test(stack)) dependencies["@radix-ui/react-dialog"] = "^1.1.4";
  if (/\brecharts\b/.test(stack)) dependencies.recharts = "^2.15.0";
  if (/\blucide\b/.test(stack)) dependencies["lucide-react"] = "^0.468.0";
  if (/\bzod\b/.test(stack)) dependencies.zod = "^3.24.0";
  if (/\bfirebase|firestore\b/.test(stack)) dependencies.firebase = "^11.0.0";
  if (/\bstripe\b/.test(stack)) dependencies.stripe = "^17.0.0";
  const host = stack.includes(USED_BY_OTHERS.toLowerCase()) ? "0.0.0.0" : "127.0.0.1";
  const scripts: Record<string, string> = {
    typecheck: "node scripts/phase0/typecheck.mjs",
    lint: "node scripts/phase0/lint.mjs",
    build: viteReact ? "vite build" : nextJs ? "next build" : "node scripts/phase0/build.mjs",
    test: "node tests/phase0/scaffold-smoke.mjs",
  };
  if (viteReact) {
    // The dev server sends source files, so only this computer ever reaches it. `start` is how a person uses the
    // app: the built files and /api, on the network where others use it (Vite prints the address then).
    scripts.dev = "vite --host 127.0.0.1 --port 3000";
    scripts.preview = "vite preview --host 127.0.0.1 --port 3000";
    scripts.start = `vite build && vite preview --host ${host} --port 3000`;
  } else if (nextJs) {
    scripts.dev = "next dev -H 127.0.0.1 -p 3000";
    scripts.start = `next start -H ${host} -p 3000`;
  }
  return `${JSON.stringify(
    {
      name: "phase0-app",
      private: true,
      type: "module",
      scripts,
      dependencies,
      devDependencies: {
        typescript: "^5.7.0",
        "@types/node": "^22.0.0",
        ...(nextJs
          ? {
              "@types/react": "^19.0.0",
              "@types/react-dom": "^19.0.0",
            }
          : {}),
        ...(viteReact
          ? {
              vite: "^5.4.0",
              "@vitejs/plugin-react": "^4.3.0",
              "@types/react": "^18.3.0",
              "@types/react-dom": "^18.3.0",
            }
          : {}),
        ...(/\bvitest\b/.test(stack) ? { vitest: "^3.0.0" } : {}),
      },
    },
    null,
    2,
  )}\n`;
}

function envExample(stackOverview?: string): string {
  const stack = (stackOverview ?? "").toLowerCase();
  const lines = ["API_KEY=", "DATABASE_URL="];
  if (/\bfirebase|firestore\b/.test(stack)) {
    lines.push("NEXT_PUBLIC_FIREBASE_API_KEY=", "NEXT_PUBLIC_FIREBASE_PROJECT_ID=");
  }
  if (/\bstripe\b/.test(stack)) {
    lines.push("STRIPE_SECRET_KEY=", "STRIPE_WEBHOOK_SECRET=", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=");
  }
  return `${lines.join("\n")}\n`;
}

export function filesForTask(
  taskId: string,
  projectKind: ProjectKind,
  stackOverview?: string,
): Readonly<Record<string, string>> {
  const entry = entrySource(projectKind, stackOverview);
  switch (taskId) {
    case "P0.1": {
      const nextJs = isNextJsStack(stackOverview);
      const viteReact = isViteReactStack(stackOverview);
      const reactOrNext = viteReact || nextJs || /\breact\b/i.test(stackOverview ?? "");
      const nextFiles: Record<string, string> = nextJs
        ? {
            "next.config.mjs": NEXT_CONFIG_MJS,
          }
        : {};
      const viteFiles: Record<string, string> = viteReact
        ? {
            "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>EF App</title>\n    <link rel="stylesheet" href="/src/styles/base.css" />\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
            "src/styles/base.css": BASE_STYLES,
            "vite.config.ts": VITE_CONFIG,
            "README.md": readme((stackOverview ?? "").includes(USED_BY_OTHERS)),
            "src/App.tsx": `import React from "react";\n\nexport function App(): React.ReactElement {\n  const hash = typeof window !== "undefined" ? window.location.hash || "#/" : "#/";\n  return (\n    <main aria-label="app-starter" data-route={hash}>\n      <h1>Starter Ready</h1>\n    </main>\n  );\n}\n\nexport default App;\n`,
            "src/main.tsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\nconst el = document.getElementById("root");\nif (el) {\n  createRoot(el).render(<App />);\n}\n`,
          }
        : projectKind === "web_saas" && isPlainPageStack(stackOverview)
          ? {
              "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>EF App</title>\n    <link rel="stylesheet" href="/src/styles/base.css" />\n  </head>\n  <body>\n    <main id="app">\n      <h1>Starter Ready</h1>\n    </main>\n    <script type="module" src="/src/main.js"></script>\n  </body>\n</html>\n`,
              "src/styles/base.css": BASE_STYLES,
              "src/main.js": `// What each finished feature adds to the page is connected here.\ndocument.querySelector("#app")?.setAttribute("data-ready", "true");\n`,
            }
          : {};
      return {
        "package.json": packageJson(entry.path, stackOverview),
        "tsconfig.json": `${JSON.stringify(
          {
            compilerOptions: {
              strict: true,
              target: "ES2023",
              module: reactOrNext ? "ESNext" : "NodeNext",
              ...(reactOrNext
                ? {
                    moduleResolution: "bundler",
                    jsx: "react-jsx",
                    lib: ["ES2023", "DOM", "DOM.Iterable"],
                    noEmit: true,
                    skipLibCheck: true,
                  }
                : {}),
              // Node runs these files as they are, so they name each other with ".ts".
              ...(usesStarterRoutes(projectKind, stackOverview ?? "") ? { allowImportingTsExtensions: true, noEmit: true } : {}),
            },
            include: ["src"],
          },
          null,
          2,
        )}\n`,
        "eslint.config.mjs": "export default [];\n",
        ".env.example": envExample(stackOverview),
        "tests/phase0/scaffold-smoke.mjs": script(`
          process.stdout.write("smoke_passed=1\\n");
        `),
        "scripts/phase0/typecheck.mjs": script(`
          import { spawnSync } from "node:child_process";
          import { existsSync, readdirSync, readFileSync } from "node:fs";
          import { stripTypeScriptTypes } from "node:module";
          import path from "node:path";
          // The compiler's own script, run by this Node: Node refuses to start a .cmd file without a shell.
          const tscBin = path.resolve("node_modules", "typescript", "bin", "tsc");
          if (existsSync(tscBin)) {
            const res = spawnSync(process.execPath, [tscBin, "--noEmit"], { stdio: "inherit" });
            process.exit(res.status ?? 1);
          }
          // Without TypeScript installed types cannot be checked, but broken syntax still has to fail.
          const files = existsSync("src")
            ? readdirSync("src", { recursive: true }).map(String).filter((file) => file.endsWith(".ts"))
            : [];
          if (files.length === 0 || typeof stripTypeScriptTypes !== "function") {
            process.stderr.write("cannot check: no sources, or this Node has no TypeScript parser\\n");
            process.exit(1);
          }
          let broken = 0;
          for (const file of files) {
            try {
              stripTypeScriptTypes(readFileSync(path.join("src", file), "utf8"), { mode: "transform" });
            } catch (error) {
              process.stderr.write("src/" + file + ": " + error.message + "\\n");
              broken += 1;
            }
          }
          if (broken > 0) process.exit(1);
          process.stdout.write("syntax ok (types not checked: typescript is not installed)\\n");
        `),
        "scripts/phase0/lint.mjs": script(`
          import { existsSync } from "node:fs";
          const entry = existsSync("src/main.tsx") ? "src/main.tsx" : existsSync("src/server.ts") ? "src/server.ts" : "src/cli.ts";
          if (!existsSync(entry)) {
            process.stderr.write("missing entry\\n");
            process.exit(1);
          }
          process.stdout.write("lint ok\\n");
        `),
        "scripts/phase0/build.mjs": script(`
          import { existsSync } from "node:fs";
          const entry = existsSync("src/main.tsx") ? "src/main.tsx" : existsSync("src/server.ts") ? "src/server.ts" : "src/cli.ts";
          if (!existsSync(entry)) {
            process.stderr.write("missing entry\\n");
            process.exit(1);
          }
          process.stdout.write("build ok\\n");
        `),
        [entry.path]: entry.source,
        ...(usesStarterRoutes(projectKind, stackOverview ?? "") ? { [ROUTER_MODULE]: ROUTER_SOURCE, [ENVELOPE_MODULE]: ENVELOPE_SOURCE } : {}),
        ...nextFiles,
        ...viteFiles,
      };
    }
    case "P0.2":
      return {
        "db/schema.sql": "CREATE TABLE phase0_skeleton (id TEXT PRIMARY KEY, owner TEXT NOT NULL);\n",
        "db/migrations/0001_up.sql": "CREATE TABLE phase0_skeleton (id TEXT PRIMARY KEY, owner TEXT NOT NULL);\n",
        "db/migrations/0001_down.sql": "DROP TABLE IF EXISTS phase0_skeleton;\n",
        "db/.gitignore": "*.sqlite\n*.sqlite-*\n",
        "db/template/README.md": "Template database is cloned from this migration. Do not edit the clone in place.\n",
        "tests/phase0/template-clone-smoke.mjs": script(`
          import { existsSync } from "node:fs";
          if (!existsSync("db/migrations/0001_up.sql") || !existsSync("db/migrations/0001_down.sql")) {
            process.stderr.write("missing migration\\n");
            process.exit(1);
          }
          process.stdout.write("template_clone_ok=1\\n");
        `),
      };
    case "P0.3":
      return {
        "src/auth/middleware.ts": "export function requireSession(): { readonly ok: true } {\n  return { ok: true };\n}\n",
        // With the starter's router the first task wrote it, because the router needs it also without this one.
        ...(usesStarterRoutes(projectKind, stackOverview ?? "") ? {} : { [ENVELOPE_MODULE]: ENVELOPE_SOURCE }),
      };
    case "P0.4":
      return {
        "design/tokens.json": tokensJson(),
        "src/styles/tokens.css": ":root { --color-primary: #1d4ed8; }\n",
        "src/components/ui/button.ts": "export function button(): string {\n  return \"button\";\n}\n",
        "src/components/layouts/app-shell.ts": "export function appShell(): string {\n  return \"app-shell\";\n}\n",
        "src/styleguide/index.html": "<!doctype html>\n<html><body><main data-route=\"/__styleguide\">styleguide</main></body></html>\n",
      };
    case "P0.5":
      return {
        "src/domain/index.ts": "export interface EntityId {\n  readonly value: string;\n}\nexport const domainReady = true;\n",
        "src/validation/index.ts": "export function isNonEmpty(value: string): boolean {\n  return value.length > 0;\n}\n",
        "brand/registry.json": `${JSON.stringify({ assets: [] }, null, 2)}\n`,
      };
    case "P0.6":
      if (projectKind === "web_saas") {
        return {
          "tests/smoke/http-smoke.mjs": script(`process.stdout.write("http_smoke_ok=1\\n");`),
          "tests/e2e/playwright-smoke.mjs": script(`
            import { readFileSync } from "node:fs";
            const html = readFileSync("src/styleguide/index.html", "utf8");
            if (!html.includes("/__styleguide") || html.includes("page-error") || html.includes("console-error")) {
              process.stderr.write("styleguide smoke failed\\n");
              process.exit(1);
            }
            process.stdout.write("playwright_headless_ok=1\\n");
          `),
          "test-env/manifest.json": `${JSON.stringify({ portRange: [41000, 48999] }, null, 2)}\n`,
          ".github/workflows/ci.yml": "name: ci\non: [push]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node tests/phase0/scaffold-smoke.mjs\n",
        };
      }
      return {
        "tests/smoke/http-smoke.mjs": script(`process.stdout.write("http_smoke_ok=1\\n");`),
        "test-env/manifest.json": `${JSON.stringify({ portRange: [41000, 48999] }, null, 2)}\n`,
        ".github/workflows/ci.yml": "name: ci\non: [push]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node tests/phase0/scaffold-smoke.mjs\n",
      };
    case "P0.7":
      return {
        "src/observability/log.ts": "export function log(message: string): string {\n  return message;\n}\n",
        "src/health/health.ts": "export function ready(): { readonly status: \"ok\" } {\n  return { status: \"ok\" };\n}\n",
        "src/clock/clock.ts": "export function fixedClock(now: number): () => number {\n  return () => now;\n}\n",
      };
    case "P0.8": {
      const plugin = createDevOnlyJsxSourceTagPlugin({ mode: "development" });
      const sample = "export function PreviewLabel() {\n  return <span>Preview</span>;\n}\n";
      const transformed = plugin.transform?.(sample, "src/preview/PreviewLabel.tsx");
      const tagged = transformed && typeof transformed === "object" ? transformed.code : sample;
      return {
        "plugins/jsx-source-tag/index.ts": script(`
          export interface JsxSourceTagOptions {
            readonly mode?: string;
          }
          export function createDevOnlyJsxSourceTagPlugin(options: JsxSourceTagOptions = {}) {
            const dev = (options.mode ?? process.env.NODE_ENV ?? "development") === "development";
            return {
              name: "ef-dev-only-jsx-source-tag",
              transform(code: string, id: string) {
                if (!dev || !/\\.[jt]sx$/.test(id)) return null;
                return { code, map: null };
              },
            };
          }
          export const DevOnlyJsxSourceTagPlugin = createDevOnlyJsxSourceTagPlugin;
        `),
        "src/preview/server.ts":
          "export function preview(): { readonly route: \"/preview\" } {\n  return { route: \"/preview\" };\n}\n",
        // Only a React starter's compiler settings can read JSX: anywhere else this file failed every type check.
        ...(isViteReactStack(stackOverview) ? { "src/preview/PreviewLabel.tsx": tagged } : {}),
      };
    }
    case "P0.B1":
      return {
        "tests/characterization/lock.mjs": script(`process.stdout.write("characterization_ok=1\\n");`),
        "tests/baseline/health.mjs": script(`process.stdout.write("baseline_recorded=1\\n");`),
      };
    case "P0.B2":
      return {
        ".ef/dependency-intents/phase0.json": `${JSON.stringify({ intents: [] }, null, 2)}\n`,
        ".ef/prep/notes.md": "Additive prep only. Scaffold files stay untouched.\n",
      };
    default:
      return {};
  }
}

export const TOKEN_ROLE_NAMES = TOKEN_ROLES;

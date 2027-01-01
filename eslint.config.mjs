import path from "node:path";
import tseslint from "typescript-eslint";
import importPlugin from "eslint-plugin-import";
import { DAG_RANK, TEST_ONLY_PACKAGES } from "./scripts/layers.mjs";

/** A test file: anything under a tests folder, or named *.test.* / *.system.test.* / *.release.test.*. */
function isTestFile(filename) {
  const normalized = filename.replaceAll("\\", "/");
  return /\/tests?\//.test(normalized) || /\.(system|release)?\.?test\.[cm]?[jt]sx?$/.test(normalized);
}

const SOURCE_GLOBS = [
  "packages/**/*.ts",
  "apps/**/*.ts",
  "apps/**/*.tsx",
  "spikes/**/*.ts",
  "corpus/**/*.ts",
  "benchmarks/**/*.ts",
  "tests/**/*.ts",
];

/** The workspace a file belongs to, by its folders under the repository root: a folder "apps" deeper down is no workspace. */
function workspaceId(filename) {
  const inside = path.relative(import.meta.dirname, filename).replaceAll("\\", "/");
  const [top, name] = inside.split("/");
  if (top === "packages" || top === "apps") return name ?? null;
  if (top === "spikes" || top === "corpus" || top === "benchmarks") return top;
  if (inside.startsWith("tests/e2e/")) return "e2e";
  return null;
}

const layerBoundary = {
  meta: {
    type: "problem",
    docs: { description: "Keep workspace imports on the layer DAG and public barrels." },
    schema: [],
    messages: {
      deep: "Import {{spec}} bypasses the package barrel src/index.ts.",
      upward: "Layer {{from}} cannot import {{spec}} (layer {{to}}).",
      unknown: "Unknown workspace package in import {{spec}}.",
      testOnlySource: "Only test files may import {{spec}}; src must not depend on the test tooling.",
    },
  },
  create(context) {
    const sourceId = workspaceId(context.filename);
    function check(spec, node) {
      if (typeof spec !== "string" || !sourceId) return;
      if (spec.startsWith("@ef-harness/")) {
        const rest = spec.slice("@ef-harness/".length);
        const [id, ...extra] = rest.split("/");
        if (id && TEST_ONLY_PACKAGES.includes(id)) {
          if (extra.length > 0) {
            context.report({ node, messageId: "deep", data: { spec } });
            return;
          }
          // The test tooling: only test files import it. Its own src is the package itself.
          if (sourceId !== id && !isTestFile(context.filename)) {
            context.report({ node, messageId: "testOnlySource", data: { spec } });
          }
          return;
        }
        if (!id || DAG_RANK[id] === undefined) {
          context.report({ node, messageId: "unknown", data: { spec } });
          return;
        }
        if (extra.length > 0) {
          context.report({ node, messageId: "deep", data: { spec } });
          return;
        }
        const from = DAG_RANK[sourceId];
        const to = DAG_RANK[id];
        if (from === undefined || to === undefined || to >= from) {
          context.report({
            node,
            messageId: "upward",
            data: { spec, from: String(from), to: String(to) },
          });
        }
        return;
      }
      if (!spec.startsWith(".")) return;
      const resolved = path.resolve(path.dirname(context.filename), spec).replaceAll("\\", "/");
      const targetId = workspaceId(`${resolved}/file`);
      if (!targetId || targetId === sourceId) return;
      const from = DAG_RANK[sourceId];
      const to = DAG_RANK[targetId];
      if (from === undefined || to === undefined || to >= from) {
        context.report({
          node,
          messageId: "upward",
          data: { spec, from: String(from), to: String(to) },
        });
      }
    }
    return {
      ImportDeclaration(node) {
        check(node.source.value, node.source);
      },
      ImportExpression(node) {
        if (node.source.type === "Literal") check(node.source.value, node.source);
      },
    };
  },
};

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      // Built or written by a run, never by hand.
      "**/dist-bundle/**",
      "test-results/**",
      // Broken on purpose: its own test counts these faults (benchmarks/tests/semi-built-vibe-app.release.test.ts).
      "benchmarks/semi-built-vibe-app/**",
      "**/node_modules/**",
      "**/coverage/**",
      "**/*.sql",
      "**/*.mmd",
      "**/*.svg",
      "**/*.md",
      "schema/**",
      "tools/**",
      "research/**",
      // Stray duplicate checkout that lives inside this working tree (not part of the repo).
      "ef-harness/**",
      "packages/governor/prebuilt/**",
      // The desktop app's source (OpenCode with EF changes) has its own checks, run from inside it.
      "opencode/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: SOURCE_GLOBS,
    plugins: {
      import: importPlugin,
      ef: { rules: { "layer-boundary": layerBoundary } },
    },
    rules: {
      "no-empty": "error",
      "no-warning-comments": ["error", { terms: ["todo", "fixme", "xxx"], location: "anywhere" }],
      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "import/no-cycle": ["error", { maxDepth: 10, ignoreExternal: true }],
      "ef/layer-boundary": "error",
    },
  },
  {
    // S5: background work nobody handles is found before it runs.
    files: ["apps/daemon/src/**/*.ts", "apps/opencode-plugin/src/**/*.ts", "packages/*/src/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: { "@typescript-eslint/no-floating-promises": "error" },
  },
  {
    files: ["scripts/**/*.mjs", "eslint.config.mjs"],
    plugins: {
      ef: { rules: { "layer-boundary": layerBoundary } },
    },
    rules: {
      "no-empty": "error",
      "no-warning-comments": ["error", { terms: ["todo", "fixme", "xxx"], location: "anywhere" }],
      "ef/layer-boundary": "error",
    },
  },
);

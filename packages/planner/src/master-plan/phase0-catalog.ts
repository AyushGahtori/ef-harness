import { ENVELOPE_MODULE, ROUTER_MODULE } from "../phase0/handlers.js";
import { isUiProjectKind } from "@ef-harness/shared-contracts";

import type { PlanningProfile } from "./phase0-shared.js";
import type { Phase0Recipe } from "./types.js";

const SCAFFOLD_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "eslint.config.mjs",
  "prettier.config.mjs",
  ".env.example",
  "vitest.config.ts",
  "tests/phase0/scaffold-smoke.test.ts",
] as const;

/** Routes the Phase 0 scaffold serves; a plan's check that calls one is not a missing contract (scorecard check 3). */
// GET /health (P0.7 health check), GET /__styleguide (P0.4 dev styleguide), GET /preview (P0.8 preview entry).
export const PHASE0_ROUTES: readonly string[] = ["GET /health", "GET /__styleguide", "GET /preview"];

/** Next.js scaffold files Phase 0 owns on top of SCAFFOLD_FILES (WP15). */
const NEXT_SCAFFOLD_FILES = [
  "next.config.mjs",
  "src/app/layout.tsx",
  "src/app/globals.css",
  "src/components/navigation/AppNavigation.tsx",
] as const;

// The navigation component is part of this scaffold (P0.1), not a parallel recipe: layout.tsx mounts it, and
// two recipes may not write the same file. It links the main screens so the shell has links from the start.
const NEXT_SCAFFOLD_STEPS = [
  "Create the package manifest with a private name, type module, next, react, react-dom, and scripts for dev, build, typecheck, lint, and test.",
  "Add next.config.mjs, a strict TypeScript config, an ESLint flat config, and a Prettier config.",
  "Write .env.example with empty values and no live credentials.",
  "Add src/components/navigation/AppNavigation.tsx: a named export with a next/link entry for each main screen the architecture lists (for example Deck, Liked, and Orders).",
  "Add the root layout src/app/layout.tsx that mounts AppNavigation above the page children, and src/app/globals.css. Feature tasks add their own src/app pages and src/app/api routes.",
  "Add vitest.config.ts and tests/phase0/scaffold-smoke.test.ts that imports src/app/layout.tsx.",
  "Install dependencies via the package manager and commit a clean pnpm-lock.yaml.",
];

/** P0.3 says only what the settled answers need: a one-space app gets no tenant work, an app without sign-in no sessions. */
function accessRecipe(oneSpace: boolean, noSignIn: boolean, router: boolean, featureSignIn: boolean): Pick<Phase0Recipe, "title" | "steps"> {
  const envelope = router ? `The shared answer and error shape is in ${ENVELOPE_MODULE} already: add no other.` : "Add one shared error and response envelope that later routes must use.";
  const only = "Do not implement feature endpoints in this recipe.";
  if (noSignIn) {
    return {
      title: "Shared request checks and the error envelope",
      steps: ["Nobody signs in: add no accounts, sessions, roles or tenants.", envelope, only],
    };
  }
  if (featureSignIn && !oneSpace) {
    return {
      title: "Tenant and role checks plus the shared error envelope",
      steps: ["Add tenant and role-check middleware primitives. The feature that owns sign-in builds the sign-in: add none here.", envelope, only],
    };
  }
  if (featureSignIn) {
    return {
      title: "Shared request checks and the error envelope",
      steps: ["The feature that owns sign-in builds it: add no accounts, sessions or roles here.", envelope, only],
    };
  }
  if (oneSpace) {
    return {
      title: "Sign-in sessions, role checks and the shared error envelope",
      steps: ["Add session and role-check middleware primitives. The app has one space: add no tenant or organisation columns or checks.", envelope, only],
    };
  }
  return {
    title: "Auth, session, and tenant middleware plus the shared error envelope",
    steps: ["Add session, tenant, and role-check middleware primitives.", envelope, only],
  };
}

function recipe(input: Phase0Recipe): Phase0Recipe {
  return input;
}

export function phase0Catalog(
  profile: PlanningProfile,
  options: { readonly nextWeb?: boolean; readonly oneSpace?: boolean; readonly noSignIn?: boolean; readonly featureSignIn?: boolean; readonly starterRoutes?: boolean } = {},
): ReadonlyMap<string, Phase0Recipe> {
  const cli = profile.projectKind === "cli_tool" && !profile.brownfield;
  // Next.js owns its own entry (the root layout) and its scaffold files; other stacks keep src/server.ts or src/cli.ts.
  const nextWeb = options.nextWeb === true && !profile.brownfield;
  const entry = nextWeb ? "src/app/layout.tsx" : cli ? "src/cli.ts" : "src/server.ts";
  // False for a stack with its own server framework or none (phase0/handlers.ts).
  const router = !nextWeb && !cli && !profile.brownfield && options.starterRoutes !== false;
  const scaffoldWrites = nextWeb ? [...SCAFFOLD_FILES, ...NEXT_SCAFFOLD_FILES] : [...SCAFFOLD_FILES, entry, ...(router ? [ROUTER_MODULE, ENVELOPE_MODULE] : []), "README.md"];
  const ui = isUiProjectKind(profile.projectKind) && !profile.brownfield;
  const smokeScope = ui
    ? ["tests/smoke/**", "tests/e2e/**", "playwright.config.ts", "test-env/**", ".github/workflows/ci.yml"]
    : ["tests/smoke/**", "test-env/**", ".github/workflows/ci.yml"];
  const smokeSteps = ui
    ? [
        "Wire the test environment so servers lease loopback ports in 41000-48999 and tear down with zero leaked child processes.",
        "Add a Playwright smoke project and an HTTP smoke that requests the application health route.",
        "Add a CI workflow stub that runs typecheck, lint, and the smoke suite on the integration branch.",
      ]
    : cli
      ? [
          "Wire the test environment so any local stub leases loopback ports in 41000-48999 and tears down cleanly.",
          "Add a CLI smoke harness that runs the built entry with fixture arguments and asserts exit code 0.",
          "Add a CI workflow stub that runs typecheck, lint, and the CLI smoke suite.",
        ]
      : [
          "Wire the test environment so servers lease loopback ports in 41000-48999 and tear down with zero leaked child processes.",
          "Add an HTTP smoke harness against the API health route. Do not add a browser project.",
          "Add a CI workflow stub that runs typecheck, lint, and the HTTP smoke suite.",
        ];

  const recipes: Phase0Recipe[] = [
    recipe({
      id: "P0.1",
      title: "Project scaffold, manifest, lockfile, configs, env example, and test runner",
      stage: "serial",
      dependsOn: [],
      level: "Junior",
      writeScope: scaffoldWrites,
      steps: nextWeb ? NEXT_SCAFFOLD_STEPS : [
        ...(router ? [`Write ${ROUTER_MODULE} and ${ENVELOPE_MODULE}: the router that turns Node's requests into Request and Response, and the one shape of every answer.`] : []),
        "Create the package manifest with a private name, type module, and scripts for typecheck, lint, and test.",
        "Add a strict TypeScript config, an ESLint flat config, and a Prettier config.",
        "Write .env.example with empty values and no live credentials.",
        `Add vitest.config.ts and tests/phase0/scaffold-smoke.test.ts that imports ${entry}.`,
        `Add the runnable entry module ${entry}.`,
        "Install dependencies via the package manager and commit a clean pnpm-lock.yaml.",
      ],
      expectedOutputs: scaffoldWrites,
      refs: ["package-manager"],
    }),
    recipe({
      id: "P0.2",
      title: "Primary database schema skeleton, migration harness, and template database",
      stage: "parallel",
      dependsOn: profile.brownfield ? [] : ["P0.1"],
      level: "Mid",
      writeScope: ["db/.gitignore", "db/schema.sql", "db/migrations/**", "db/template/**", "src/db/**"],
      steps: [
        "Write the skeleton schema with primary keys, ownership, and the relations other features share.",
        "Add a migration harness that applies and rolls back the skeleton on an empty database.",
        "Create db/schema.sql from .ef-harness/plans/schema.sql and a deterministic migration plus seed runner.",
        "Write src/db/database.ts: getDatabase() opens the one database of the app and makes the tables of db/schema.sql; openDatabase(file) opens another file, or \":memory:\" in a test.",
      ],
      expectedOutputs: ["db/schema.sql", "db/migrations/**", "db/template/**", "src/db/**"],
      refs: ["schema.sql"],
    }),
    recipe({
      id: "P0.3",
      ...accessRecipe(options.oneSpace === true, options.noSignIn === true, router, options.featureSignIn === true),
      stage: "parallel",
      dependsOn: profile.brownfield ? [] : ["P0.1"],
      level: "Mid",
      // With the router, the first task owns src/http: the router needs the error shape also when this task is left out.
      writeScope: router ? ["src/auth/**"] : options.featureSignIn === true && options.oneSpace === true ? ["src/http/**"] : ["src/auth/**", "src/http/**"],
      expectedOutputs: router ? ["src/auth/**"] : options.featureSignIn === true && options.oneSpace === true ? ["src/http/**"] : ["src/auth/**", "src/http/**"],
      refs: [],
    }),
    recipe({
      id: "P0.4",
      title: "UI design system foundation and styleguide harness",
      stage: "parallel",
      dependsOn: profile.brownfield ? [] : ["P0.1"],
      level: "Mid",
      writeScope: [
        "design/tokens.json",
        "src/styles/**",
        "src/components/ui/**",
        "src/components/layouts/**",
        "src/styleguide/**",
      ],
      steps: [
        "Author design/tokens.json as W3C design tokens: color roles, type scale, 4px spacing, radii, elevation, motion, light and dark.",
        "Compile tokens with Style Dictionary into CSS variables and the Tailwind theme.",
        "Add shadcn/ui-style primitives and layout templates for app shell, list, detail, form, auth, and print.",
        "Add a dev-only /__styleguide route rendering all design-system primitives.",
      ],
      expectedOutputs: [
        "design/tokens.json",
        "src/styles/**",
        "src/components/ui/**",
        "src/components/layouts/**",
        "src/styleguide/**",
      ],
      refs: ["design-system"],
    }),
    recipe({
      id: "P0.5",
      title: "Shared domain types, validation schemas, and brand asset registry",
      stage: "parallel",
      dependsOn: ["P0.1"],
      level: "Junior",
      writeScope: ["src/domain/**", "src/validation/**", "brand/**"],
      steps: [
        "Add shared domain types that later features import instead of redeclaring.",
        "Add canonical validation schemas for those types.",
        "Add a brand asset registry and do not copy binary assets into feature folders.",
      ],
      expectedOutputs: ["src/domain/**", "src/validation/**", "brand/**"],
      refs: ["brand-registry"],
    }),
    recipe({
      id: "P0.6",
      title: "Test environment, smoke harness, and CI workflow stub",
      stage: "parallel",
      dependsOn: ["P0.1"],
      level: "Junior",
      writeScope: smokeScope,
      steps: smokeSteps,
      expectedOutputs: smokeScope,
      refs: ["smoke-harness"],
    }),
    recipe({
      id: "P0.7",
      title: "Observability, health checks, and deterministic clock hooks",
      stage: "parallel",
      dependsOn: ["P0.1"],
      level: "Mid",
      writeScope: ["src/observability/**", "src/health/**", "src/clock/**"],
      steps: [
        "Add request logging and a health-check middleware.",
        "Add a deterministic clock and seed hook so tests never read the wall clock.",
        "Keep this tree disjoint from auth, domain, and UI trees.",
      ],
      expectedOutputs: ["src/observability/**", "src/health/**", "src/clock/**"],
      refs: [],
    }),
    recipe({
      id: "P0.8",
      title: "Dev JSX source tagging and preview server entrypoint",
      stage: "parallel",
      dependsOn: ["P0.1"],
      level: "Junior",
      writeScope: ["plugins/jsx-source-tag/**", "src/preview/**"],
      steps: [
        "Add a dev-only JSX source-tagging plugin for the preview.",
        "Add the preview server entrypoint.",
        "Do not enable the source-tagging plugin in production builds.",
      ],
      expectedOutputs: ["plugins/jsx-source-tag/**", "src/preview/**"],
      refs: ["preview"],
    }),
    recipe({
      id: "P0.B1",
      title: "Brownfield characterization tests and baseline test health",
      stage: "parallel",
      dependsOn: [],
      level: "Mid",
      writeScope: ["tests/characterization/**", "tests/baseline/**"],
      steps: [
        "Add characterization tests that lock the behavior this change must not break.",
        "Record the baseline test-health result for the existing suite.",
        "Do not edit package.json, pnpm-lock.yaml, tsconfig.json, ESLint config, or Prettier config.",
      ],
      expectedOutputs: ["tests/characterization/**", "tests/baseline/**"],
      refs: ["brownfield-baseline"],
    }),
    recipe({
      id: "P0.B2",
      title: "Brownfield dependency preparation without scaffold changes",
      stage: "parallel",
      dependsOn: [],
      level: "Junior",
      writeScope: [".ef/dependency-intents/**", ".ef/prep/**"],
      steps: [
        "Write additive dependency intents for the kernel installer.",
        "Prepare only the notes this change needs. Do not rewrite the working tree structure.",
        "Do not edit package.json or the lockfile in this recipe.",
      ],
      expectedOutputs: [".ef/dependency-intents/**", ".ef/prep/**"],
      refs: ["brownfield-prep"],
    }),
    recipe({
      id: "P0.B-Stabilize",
      title: "Stabilize baseline failing tests, broken build, and critical defects",
      stage: "parallel",
      dependsOn: [],
      level: "Mid",
      writeScope: ["tests/stabilize/**", ".ef/stabilize/**"],
      steps: [
        "Repair failing baseline tests and broken build or lint checks identified by X-Ray.",
        "Preserve existing public contracts while resolving baseline defects.",
        "Do not rewrite unrelated subsystems or scaffold files.",
      ],
      expectedOutputs: ["tests/stabilize/**", ".ef/stabilize/**"],
      refs: ["brownfield-stabilize"],
    }),
    recipe({
      id: "P0.B-TestRunner",
      title: "Wire brownfield test runner and baseline smoke harness",
      stage: "parallel",
      dependsOn: [],
      level: "Junior",
      writeScope: ["vitest.config.ts", "tests/smoke/**"],
      steps: [
        "Add a minimal test runner configuration when the repository has zero tests.",
        "Add a smoke test proving the runner executes cleanly without modifying existing source files.",
      ],
      expectedOutputs: ["vitest.config.ts", "tests/smoke/**"],
      refs: ["brownfield-test-runner"],
    }),
  ];
  return new Map(recipes.map((item) => [item.id, item]));
}

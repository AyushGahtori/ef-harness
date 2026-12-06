import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A real existing project on disk with a real git history: a small Next.js + Prisma kitchen app.
 * Tests build it instead of hand-writing scanner results, so the same files the L0 scanner reads in
 * production are the files under test.
 */

function write(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function git(root: string, args: string): void {
  execSync(`git ${args}`, { cwd: root, stdio: "ignore", windowsHide: true });
}

export interface ExistingRepoOptions {
  /** Declare real npm dependencies (a normal app does). Off gives a dependency-free repo whose scripts can run anywhere. */
  readonly withDependencies?: boolean;
  /** Add a test file so the repo reads as one that already has tests. */
  readonly withTests?: boolean;
}

export interface ExistingRepoFixture {
  readonly root: string;
  readonly headSha: string;
  cleanup(): void;
}

export function createExistingKitchenRepo(options: ExistingRepoOptions = {}): ExistingRepoFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-existing-repo-"));
  const withDependencies = options.withDependencies !== false;
  write(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "kitchen-app",
        private: true,
        scripts: {
          dev: "next dev",
          typecheck: "node scripts/typecheck.mjs",
          build: "node scripts/build.mjs",
          lint: "node scripts/lint.mjs",
          ...(options.withTests === true ? { test: "node scripts/test.mjs" } : {}),
        },
        ...(withDependencies
          ? {
              dependencies: { next: "14.2.0", react: "18.3.0", "@prisma/client": "5.14.0" },
              devDependencies: { prisma: "5.14.0", typescript: "5.4.0" },
            }
          : {}),
      },
      null,
      2,
    )}\n`,
  );
  write(root, "tsconfig.json", '{ "compilerOptions": { "strict": true } }\n');
  write(root, "scripts/typecheck.mjs", "process.stdout.write('typecheck ok\\n');\n");
  write(root, "scripts/build.mjs", "process.stdout.write('build ok\\n');\n");
  write(root, "scripts/lint.mjs", "process.stderr.write('40 problems\\n'); process.exit(1);\n");
  write(root, "scripts/test.mjs", "process.stdout.write('tests ok\\n');\n");
  write(root, "app/page.tsx", "export default function Home() { return null; }\n");
  write(root, "app/dashboard/page.tsx", "export default function Dashboard() { return null; }\n");
  write(root, "app/(auth)/login/page.tsx", "export default function Login() { return null; }\n");
  write(root, "app/api/orders/route.ts", "export async function GET() { return Response.json([]); }\n");
  write(root, "app/api/orders/[id]/route.ts", "export async function GET() { return Response.json({}); }\n");
  write(root, "lib/db.ts", "export const url = process.env.DATABASE_URL;\nexport const secret = process.env.SESSION_SECRET;\n");
  write(
    root,
    "prisma/schema.prisma",
    "model User {\n  id String @id\n}\n\nmodel Order {\n  id String @id\n  userId String\n}\n",
  );
  write(root, ".env.example", "DATABASE_URL=\nSTRIPE_KEY=\n");
  write(root, "README.md", "# Kitchen app\n");
  if (options.withTests === true) {
    write(root, "tests/orders.test.ts", "export {};\n");
  }
  git(root, "init -q");
  git(root, 'config user.email "test@ef-harness.local"');
  git(root, 'config user.name "EF Harness Test"');
  git(root, "add -A");
  git(root, 'commit -q -m "initial kitchen app"');
  const headSha = execSync("git rev-parse HEAD", { cwd: root, windowsHide: true }).toString().trim();
  return {
    root,
    headSha,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

/** A folder that only holds docs and a license: nothing to preserve, so it is a new project. */
export function createDocsOnlyFolder(): { readonly root: string; cleanup(): void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-docs-only-"));
  write(root, "README.md", "# Notes\n");
  write(root, "LICENSE", "MIT\n");
  return {
    root,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

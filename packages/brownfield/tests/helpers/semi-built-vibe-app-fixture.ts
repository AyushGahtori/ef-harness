import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A half-built "vibe-coded" app on disk with a real git history: a Next.js + Prisma orders app whose
 * UI is wired up but whose backend is mostly stubs. It carries the kinds of debt the baseline scan
 * must record (deferral markers, a stubbed handler, a dead button, a swallowed error, placeholder copy),
 * ships media in `public/`, and has no tests. Tests build it instead of hand-writing scan results.
 */

export interface SemiBuiltVibeAppFixture {
  readonly root: string;
  /** HEAD after the first commit, i.e. the baseline the harness first saw. */
  readonly baselineSha: string;
  write(rel: string, content: string): void;
  remove(rel: string): void;
  /** Commits everything in the working tree and returns the new HEAD. */
  commit(message: string): string;
  head(): string;
  cleanup(): void;
}

function git(root: string, args: string): string {
  return execSync(`git ${args}`, { cwd: root, windowsHide: true }).toString().trim();
}

export function createSemiBuiltVibeApp(): SemiBuiltVibeAppFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-vibe-app-"));
  const write = (rel: string, content: string): void => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  };

  write(
    "package.json",
    `${JSON.stringify(
      {
        name: "vibe-orders",
        private: true,
        scripts: {
          dev: "next dev",
          typecheck: "node scripts/typecheck.mjs",
          build: "node scripts/build.mjs",
          lint: "node scripts/lint.mjs",
        },
        dependencies: { next: "14.2.0", react: "18.3.0", "@prisma/client": "5.14.0" },
        devDependencies: { prisma: "5.14.0", typescript: "5.4.0" },
      },
      null,
      2,
    )}\n`,
  );
  write("tsconfig.json", '{ "compilerOptions": { "strict": true, "paths": { "@/*": ["./*"] } } }\n');
  write("scripts/typecheck.mjs", "process.stdout.write('typecheck ok\\n');\n");
  write("scripts/build.mjs", "process.stdout.write('build ok\\n');\n");
  write("scripts/lint.mjs", "process.stdout.write('lint ok\\n');\n");
  write(
    "app/page.tsx",
    [
      'import { OrdersTable } from "@/components/orders-table";',
      "",
      "export default function Home() {",
      "  return (",
      "    <main>",
      "      <h1>Lorem ipsum orders</h1>",
      "      <OrdersTable />",
      '      <button onClick={() => {}}>Export CSV</button>',
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );
  write(
    "components/orders-table.tsx",
    [
      'import { listOrders } from "@/lib/orders";',
      "",
      ["// ", "TO", "DO", ": paginate this table"].join(""),
      "export function OrdersTable() {",
      "  const orders = listOrders();",
      "  return <table>{orders.map((order) => <tr key={order.id}><td>{order.id}</td></tr>)}</table>;",
      "}",
      "",
    ].join("\n"),
  );
  write(
    "lib/orders.ts",
    [
      "export interface Order {",
      "  id: string;",
      "  total: number;",
      "}",
      "",
      "export function listOrders(): Order[] {",
      "  return [];",
      "}",
      "",
      "export function exportOrdersCsv(): string {",
      ["  // ", "FIX", "ME", ": not implemented yet"].join(""),
      '  throw new Error("not implemented");',
      "}",
      "",
    ].join("\n"),
  );
  write(
    "app/api/orders/route.ts",
    [
      'import { listOrders } from "@/lib/orders";',
      "",
      "export async function GET() {",
      "  try {",
      "    return Response.json(listOrders());",
      "  } catch (error) {}",
      "  return Response.json([]);",
      "}",
      "",
    ].join("\n"),
  );
  write("app/api/orders/[id]/route.ts", "export async function GET() { return Response.json({}); }\n");
  write("app/dashboard/page.tsx", "export default function Dashboard() { return null; }\n");
  write("app/(auth)/login/page.tsx", "export default function Login() { return null; }\n");
  write("lib/db.ts", "export const url = process.env.DATABASE_URL;\nexport const secret = process.env.SESSION_SECRET;\n");
  write("prisma/schema.prisma", "model User {\n  id String @id\n}\n\nmodel Order {\n  id String @id\n  userId String\n}\n");
  write(".env.example", "DATABASE_URL=\nSTRIPE_KEY=\n");
  write("public/logo.png", "not-a-real-png");
  write("public/fonts/inter.woff2", "not-a-real-font");
  write("README.md", "# Vibe orders\n\nA half-built orders app.\n");
  write(".gitignore", "node_modules\n.next\n");

  git(root, "init -q");
  git(root, 'config user.email "test@ef-harness.local"');
  git(root, 'config user.name "EF Harness Test"');
  git(root, "add -A");
  git(root, 'commit -q -m "feat: scaffold orders app"');
  const baselineSha = git(root, "rev-parse HEAD");

  return {
    root,
    baselineSha,
    write,
    remove(rel) {
      fs.rmSync(path.join(root, rel), { force: true });
    },
    commit(message) {
      git(root, "add -A");
      git(root, `commit -q -m "${message}"`);
      return git(root, "rev-parse HEAD");
    },
    head: () => git(root, "rev-parse HEAD"),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

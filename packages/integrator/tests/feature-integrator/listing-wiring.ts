// A stand-in wiring writer for the aggregator tests: each need listed in a small shared file.
import { AggregatedWiringTaskBuilder } from "../../src/feature-integrator/wiring-task.js";
import type { IntegratorWiringNeed } from "../../src/feature-integrator/types.js";

const UI_KINDS = new Set(["page", "component", "nav"]);

function quote(value: string): string {
  return JSON.stringify(value);
}

function isApiPath(path: string): boolean {
  return path.startsWith("/api/") || path === "/api";
}

function isUiNeed(need: IntegratorWiringNeed): boolean {
  if (need.kind === "route" && isApiPath(need.path)) return false;
  if (need.kind === "api") return false;
  return UI_KINDS.has(need.kind) || need.kind === "route";
}

function renderFiles(featureId: string, needs: readonly IntegratorWiringNeed[], touchesUi: boolean): { path: string; text: string }[] {
  const files: { path: string; text: string }[] = [];
  const pages = needs.filter((need) => isUiNeed(need) && (need.kind === "route" || need.kind === "page" || need.kind === "component" || need.kind === "nav"));
  const apis = needs.filter((need) => need.kind === "api" || (need.kind === "route" && isApiPath(need.path)));
  const queues = needs.filter((need) => need.kind === "queue" || (!touchesUi && need.kind === "event"));
  const events = needs.filter((need) => need.kind === "event" && touchesUi);
  const crons = needs.filter((need) => need.kind === "cron");
  const health = needs.filter((need) => need.kind === "health");
  const components = needs.filter((need) => need.component && (need.kind === "component" || need.kind === "page" || need.kind === "route" || need.kind === "di" || need.kind === "export"));

  if (touchesUi || apis.length > 0) {
    const routeEntries = [...pages.filter((need) => need.kind !== "component" && need.kind !== "nav"), ...apis]
      .filter((need) => need.path.startsWith("/"))
      .map((need) => `  { path: ${quote(need.path)}, component: ${quote(need.component ?? need.taskId)}, task: ${quote(need.taskId)} },`);
    files.push({
      path: "src/routes.ts",
      text: `export const routes = [\n${routeEntries.join("\n")}\n] as const;\n`,
    });
    const apiPaths = apis.map((need) => quote(need.path));
    files.push({
      path: "src/openapi.ts",
      text: `export const featureId = ${quote(featureId)};\nexport const paths = [${apiPaths.join(", ")}] as const;\n`,
    });
    const tokens = components
      .filter((need) => need.component)
      .map((need) => `  { token: ${quote(need.component ?? need.taskId)}, task: ${quote(need.taskId)} },`);
    files.push({
      path: "src/di-container.ts",
      text: `export const container = [\n${tokens.join("\n")}\n] as const;\n`,
    });
  }
  if (touchesUi) {
    const navItems = pages
      .filter((need) => need.path.startsWith("/") && !isApiPath(need.path))
      .map((need) => `  { href: ${quote(need.path)}, label: ${quote(need.component ?? need.taskId)} },`);
    files.push({
      path: "src/nav.ts",
      text: `export const nav = [\n${navItems.join("\n")}\n] as const;\n`,
    });
    files.push({
      path: "src/app.tsx",
      text: [
        'import { routes } from "./routes.js";',
        'import { nav } from "./nav.js";',
        "",
        "export function App(): string {",
        "  const paths = routes.map((route) => route.path).join(\",\");",
        "  const links = nav.map((item) => item.href).join(\",\");",
        "  return `${paths}|${links}`;",
        "}",
        "",
      ].join("\n"),
    });
    if (events.length > 0) {
      const rows = events.map((need) => `  { event: ${quote(need.path)}, task: ${quote(need.taskId)} },`);
      files.push({
        path: "src/subscriptions.ts",
        text: `export const subscriptions = [\n${rows.join("\n")}\n] as const;\n`,
      });
    }
  }
  if (queues.length > 0) {
    const rows = queues.map((need) => quote(need.path));
    files.push({
      path: "src/queue-consumers.ts",
      text: `export const queueConsumers = [${rows.join(", ")}] as const;\n`,
    });
  }
  if (crons.length > 0) {
    const rows = crons.map((need) => `  { id: ${quote(need.taskId)}, expr: ${quote(need.path)} },`);
    files.push({
      path: "src/cron.ts",
      text: `export const cronSchedules = [\n${rows.join("\n")}\n] as const;\n`,
    });
  }
  if (health.length > 0) {
    const rows = health.map((need) => quote(need.path));
    files.push({
      path: "src/health.ts",
      text: `export const healthMetrics = [${rows.join(", ")}] as const;\n`,
    });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

export const listingWiring = (): AggregatedWiringTaskBuilder => new AggregatedWiringTaskBuilder(renderFiles);

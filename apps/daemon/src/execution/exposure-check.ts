/**
 * What a stranger on the network could get from the running app, asked over HTTP without a sign-in: the data file,
 * the server code and the owner's lists. And whether somebody else could choose the owner's first password.
 */
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { readProductPlan } from "../pipeline/product-plan-stage.js";

export interface Exposure {
  /** Addresses of reads that need a sign-in. */
  readonly protectedReads: readonly string[];
  /** The plan says the first password is accepted only from the app's own computer. */
  readonly localSetup: boolean;
  /** A hosted app: the first password needs the starter's setup code. */
  readonly setupCode?: boolean;
}

interface Contract {
  readonly id: string;
  readonly method?: unknown;
  readonly route?: unknown;
  readonly statuses?: unknown;
}

/** GET contracts that say themselves that a stranger is refused (401 or 403). Which page calls one says nothing. */
export function protectedReads(contracts: readonly Contract[]): string[] {
  return contracts.flatMap((contract) => {
    const refuses = Array.isArray(contract.statuses) && contract.statuses.some((status) => [401, 403].includes(Number((status as { code?: unknown } | null)?.code)));
    const route = typeof contract.route === "string" ? contract.route : "";
    const read = String(contract.method).toUpperCase() === "GET" && route.startsWith("/") && !route.includes(":");
    return read && refuses ? [route] : [];
  });
}

export function plannedExposure(stateDb: ProjectStateDb): Exposure {
  const rows = <T>(where: string): T[] =>
    (stateDb.writer.all(`SELECT id, fields FROM nodes WHERE status = 'active' AND ${where}`) as { id: string; fields: string }[]).map((row) => ({ ...(JSON.parse(row.fields) as Record<string, unknown>), id: row.id }) as T);
  return {
    protectedReads: protectedReads(rows<Contract>("kind = 'contract'")),
    localSetup: readProductPlan(stateDb)?.plan.rules.some((rule) => rule.id.endsWith("-first-password")) === true,
    setupCode: readProductPlan(stateDb)?.plan.rules.some((rule) => rule.id.endsWith("-setup-code")) === true,
  };
}

const DATA_FILE = /\.(?:sqlite3?|db)$/i;

function filesUnder(root: string, folder: string, wanted: (name: string) => boolean): string[] {
  const at = path.join(root, folder);
  if (!fs.existsSync(at)) return [];
  return fs.readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
    const name = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) return folder === "" || entry.name === "node_modules" ? [] : filesUnder(root, name, wanted);
    return wanted(name) ? [name] : [];
  });
}

/** The addresses at which the data file or the server code would be, if the app sent its own folder. */
function privatePaths(checkout: string): string[] {
  const data = ["", "db", "data", "public"].flatMap((folder) => filesUnder(checkout, folder, (name) => DATA_FILE.test(name)));
  if (fs.existsSync(path.join(checkout, "src/db/database.ts"))) data.push("db/app.sqlite");
  const code = ["src/server.ts", "src/db/database.ts"].filter((file) => fs.existsSync(path.join(checkout, file)));
  return [...new Set([...data.map((file) => file.replace(/^public\//, "")), ...code])].flatMap((file) => [`/${file}`, `/${file}?raw`]);
}

async function get(url: string): Promise<{ readonly status: number; readonly body: string } | null> {
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
    return { status: response.status, body: (await response.text()).slice(0, 4_000) };
  } catch {
    return null;
  }
}

/** Each finding in words for the worker who repairs it. */
export async function exposureProblems(baseUrl: string, checkout: string, exposure: Exposure): Promise<{ readonly code: string; readonly detail: string }[]> {
  const out: { code: string; detail: string }[] = [];
  for (const asked of privatePaths(checkout)) {
    const answer = await get(`${baseUrl}${asked}`);
    // A page that comes back for any address is not the file.
    if (answer?.status !== 200 || /^\s*<(?:!doctype|html)/i.test(answer.body)) continue;
    if (!/SQLite format 3|\b(?:getDatabase|openDatabase|handleApi)\b/.test(answer.body)) continue;
    out.push({ code: "private-file-sent", detail: `lost_or_wrong: ${asked} answers 200 with the app's own file, so anyone who can open the app can download what people entered. The server sends only the built pages and /api; refuse this address.` });
    break;
  }
  for (const route of exposure.protectedReads) {
    const answer = await get(`${baseUrl}${route}`);
    if (answer?.status !== 200 || /^\s*<|"ok"\s*:\s*false/.test(answer.body)) continue;
    out.push({ code: `open-route:${route}`, detail: `lost_or_wrong: GET ${route} answers 200 without a sign-in, so a stranger sees what only the owner may. Its handler must answer 401 without a signed-in session.` });
  }
  // A router from before the setup code cannot check one: that is said, not passed over.
  const without = exposure.setupCode && fs.existsSync(path.join(checkout, "src/http/router.ts")) && !fs.readFileSync(path.join(checkout, "src/http/router.ts"), "utf8").includes("isSetupCode");
  if (without) out.push({ code: "open-first-password", detail: "lost_or_wrong: the first password can be set by anyone who finds the page: this app is hosted and src/http/router.ts has no setup code. Add one there (made when the server starts, printed in its log), answer 403 unless the typed code is it, and have the setup page ask for it and say to look in the server's log." });
  // The starter's router says where a request came from and what the setup code is; a handler has to ask it.
  const router = path.join(checkout, "src/http/router.ts");
  const starter = fs.existsSync(router) ? fs.readFileSync(router, "utf8") : "";
  const asks = (name: string): boolean =>
    !starter.includes(name) || filesUnder(checkout, "src", (file) => /\.tsx?$/.test(file) && !file.startsWith("src/http/")).some((file) => new RegExp(`\\b${name}\\s*\\(`).test(fs.readFileSync(path.join(checkout, file), "utf8")));
  if (exposure.localSetup && !asks("fromThisComputer")) out.push({ code: "open-first-password", detail: "lost_or_wrong: nothing checks where the first password is sent from, so a stranger on the same network could choose it before the owner. The handler that accepts the first password answers 403 unless fromThisComputer(request) (src/http/router.ts), and the setup page says it is done on the computer the app runs on." });
  if (exposure.setupCode && !asks("isSetupCode")) out.push({ code: "open-first-password", detail: "lost_or_wrong: nothing asks for the setup code, so a stranger could choose the first password before the owner. The handler that accepts the first password answers 403 unless isSetupCode(typed) (src/http/router.ts), and the setup page asks for the code and says to look in the server's log." });
  return out;
}

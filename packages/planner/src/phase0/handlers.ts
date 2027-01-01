/**
 * The one form of a route handler in EF's own starter, and the shared pieces every app with it has from the first
 * setup. Decided here by code, so that no two tasks invent two shapes. Next.js, other server frameworks and existing
 * repositories keep their own.
 */
import { parseSignature } from "../task-author/check-fit.js";

export const ROUTER_MODULE = "src/http/router.ts";
export const ENVELOPE_MODULE = "src/http/envelope.ts";

const OTHER_SERVER = /\b(?:next(?:\.js|js| \d+)|express|fastify|koa|hono|nestjs|django|flask|rails|laravel|php)\b/i;

export function usesStarterRoutes(projectKind: string, stack: string): boolean {
  if (/cli|brownfield/i.test(projectKind) || OTHER_SERVER.test(stack)) return false;
  // A page of plain HTML and JavaScript has no server.
  return /\bvite\b|\breact\b/i.test(stack) || !/\b(?:html|vanilla)\b/i.test(stack) || /\bserver\b/i.test(stack);
}

/** The starter's limit on writes that anyone may send, per address. Reading is never limited. */
/** High enough for a busy owner on a phone or a family behind one address, low enough to stop a flood. */
export const SAVE_LIMIT = 100;
export const SAVE_LIMIT_MINUTES = 10;
export const SAVE_LIMIT_WORDS = `${String(SAVE_LIMIT)} saves in ${String(SAVE_LIMIT_MINUTES)} minutes for each address`;
export const SAVE_LIMIT_CODE = "TOO_MANY_REQUESTS";

export const HTTP_METHODS = /^(?:GET|POST|PUT|PATCH|DELETE)$/;

export const handlerSignature = (method: string): string => `${method}(request: Request, context: { params: Record<string, string> }): Promise<Response>`;

/** Whether the router can call a function of this signature. What cannot be read is taken as fine. */
export function isRequestHandler(signature: string): boolean {
  const parsed = parseSignature(signature);
  if (parsed === null) return true;
  const first = parsed.params[0];
  return (first === undefined || first.type === "Request") && /^(?:Promise<Response>|Response|Response \| Promise<Response>|)$/.test(parsed.returns);
}

/** Where code runs in the browser and where on the server: by which rule, for a new app of this stack; else null. */
export function sidesOf(projectKind: string, stackOverview: string): "vite" | "next" | null {
  if (/cli|brownfield/i.test(projectKind)) return null;
  if (/next/i.test(stackOverview)) return "next";
  return usesStarterRoutes(projectKind, stackOverview) && /vite|react/i.test(stackOverview) ? "vite" : null;
}

const SIDES = {
  vite: "Browser and server: files under src/features/<feature>/ui and every .tsx file run in the browser. They import only other browser files and shared files (no node: module, no database, no secret), each by the file's own path and never through a feature's index.ts. A feature's index.ts is its server side: it exports services and handlers and no page; the page table imports each page from its own file.",
  next: 'Browser and server: a file that starts with "use client", and what it imports, runs in the browser: no node: module, database or secret in it (type imports are fine).',
};

const PASSWORDS = `Passwords (src/db/password.ts, there already: build no other hashing or reset): hashPassword(password) is what goes into password_hash; verifyPassword(password, storedHashOrNull) checks a sign-in, also call it with null when there is no such account and answer the same. A sign-in table has expires_at and the account's id. changePassword(db, { table, accountId, currentPassword, newPassword, nowUtc }) answers "changed", "wrong", "too_short" or "too_many" and ends every sign-in of the account, so the handler then signs the person in anew. createResetCode(db, table, accountId, nowUtc) is only for a signed-in manager of accounts: the page shows the code and the link /reset-password?code=<code> once, and neither is logged. resetPassword(db, { code, newPassword, nowUtc }) answers "changed", "invalid" (one answer for every bad code) or "too_short".`;

/** Said to the architect, who plans before a stack is fixed. */
export const STARTER_HAS =
  `already there (a new TypeScript app on Node starts with these): one database, opened by getDatabase() in db/app.sqlite; the router; the one error shape of every answer; the setup code of a hosted app; a limit on writes anyone may send (${SAVE_LIMIT_WORDS}, then 429 ${SAVE_LIMIT_CODE}, never on reading; say these numbers wherever too many requests are mentioned); and, where a table has a password_hash column, storing and checking passwords, one-time reset codes and the command "npm run reset-password". Design no component, contract, rule or feature whose work is only to provide one of these.`;

/** The lines the architecture, the planners, the task author and the workers all get. */
export function buildingBlocks(has: { readonly database: boolean; readonly routes: boolean; readonly sides?: "vite" | "next" | null; readonly saveLimit?: boolean; readonly passwords?: boolean }): string[] {
  return [
    ...(has.sides ? [SIDES[has.sides]] : []),
    ...(has.passwords ? [PASSWORDS] : []),
    ...(has.database
      ? ['Database (src/db/database.ts): getDatabase() is the one open database, in db/app.sqlite or the file DATABASE_FILE names, so no task chooses where data is kept. A route handler calls it and passes it to stores and services, which take it as their first parameter. A test opens its own with openDatabase(":memory:").']
      : []),
    ...(has.routes
      ? [
          `Router (${ROUTER_MODULE}): every route handler is one export per method, ${handlerSignature("METHOD")}. It reads the body and the cookie from request and the :name parts of its path from context.params. Only src/server.ts lists the handlers, in its routes table (the final wiring task). It also exports fromThisComputer(request): boolean, true only for a request sent from the computer the app runs on (a test sets the header "x-from-this-computer": "1"). And isSetupCode(typed): boolean, true for the setup code the server prints in its log: the only source of that code, asked for when the first password of a hosted app is chosen (a test reads setupCode()).`,
          `Error shape (${ENVELOPE_MODULE}): it is there already, so no task builds an error shape of its own. A handler answers ok(data, status) as { ok: true, data } or fail(code, message, status) as { ok: false, error: { code, message } }. Several cookies are several "set-cookie" headers on the Response.`,
          ...(has.saveLimit === false
            ? []
            : [`Too many saves (${ROUTER_MODULE}): a POST, PUT, PATCH or DELETE that anyone may send without signing in starts with const refused = tooManySaves(request, new Date().toISOString()); if (refused) return refused; It allows ${SAVE_LIMIT_WORDS}, then answers 429 ${SAVE_LIMIT_CODE}. The computer the app runs on and reading are never limited. Use these numbers and this code, and take no address from any header yourself; a test of the limit sets "x-client-address".`]),
          "Clock: a function that depends on the present time takes it as a parameter nowUtc: string; the route handler passes new Date().toISOString().",
        ]
      : []),
  ];
}

export const ENVELOPE_SOURCE = `/** The one shape of every answer of this app. */
export interface ErrorBody {
  readonly code: string;
  readonly message: string;
}
export type Envelope<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ErrorBody };

export function ok(data: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json({ ok: true, data }, { status, ...(headers ? { headers } : {}) });
}

export function fail(code: string, message: string, status: number, headers?: HeadersInit): Response {
  return Response.json({ ok: false, error: { code, message } }, { status, ...(headers ? { headers } : {}) });
}
`;

export const ROUTER_SOURCE = `import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fail } from "./envelope.ts";

export type Handler = (request: Request, context: { params: Record<string, string> }) => Response | Promise<Response>;

export interface Route {
  readonly method: string;
  /** "/api/orders/:orderId": a part that starts with ":" is handed to the handler in context.params. */
  readonly path: string;
  // "never" lets a handler name its own parameters ({ orderId: string }), which the type above would refuse.
  readonly handler: (request: Request, context: never) => Response | Promise<Response>;
}

export const MAX_BODY_BYTES = 1_000_000;

/** Set by serve() from the connection itself; a value sent by the browser is thrown away. */
const LOCAL_HEADER = "x-from-this-computer";

/** Whether the request was sent from the computer the app runs on: only then may the first password be chosen. */
export const fromThisComputer = (request: Request): boolean => request.headers.get(LOCAL_HEADER) === "1";

/** Set by serve() from the connection itself; a value sent by the browser is thrown away. */
const ADDRESS_HEADER = "x-client-address";
const THIS_COMPUTER = /^(?:127\\.|::1$|::ffff:127\\.)/;

export const clientAddress = (request: Request): string => request.headers.get(ADDRESS_HEADER) ?? "";

export const SAVE_LIMIT = ${SAVE_LIMIT};
export const SAVE_WINDOW_MS = ${SAVE_LIMIT_MINUTES} * 60_000;
const saves = new Map<string, number[]>();

/**
 * For a write that anyone may send without signing in: the 429 answer when this address has saved too often, else null.
 * Counted in memory, so a restart clears it. The computer the app runs on and reading are never limited.
 */
export function tooManySaves(request: Request, nowUtc: string): Response | null {
  const address = clientAddress(request);
  if (address === "" || THIS_COMPUTER.test(address) || request.method === "GET" || request.method === "HEAD") return null;
  const now = Date.parse(nowUtc);
  const recent = (saves.get(address) ?? []).filter((at) => now - at < SAVE_WINDOW_MS);
  if (recent.length >= SAVE_LIMIT) return fail("${SAVE_LIMIT_CODE}", "Too many saves from here. Try again in a few minutes.", 429);
  saves.set(address, [...recent, now]);
  return null;
}

let code = "";

/**
 * Lets the first password of an app on a hosting service be chosen, so that a stranger cannot be first. New at each
 * start and printed in the server's log. A handler only calls isSetupCode; a test may read the code here.
 */
export function setupCode(): string {
  if (code === "") {
    code = randomBytes(5).toString("hex");
    console.log("Setup code (only asked for when the first password is chosen on a hosted app): " + code);
  }
  return code;
}

export const isSetupCode = (typed: string): boolean => typed.trim().toLowerCase() === setupCode();

function match(pattern: string, pathname: string): Record<string, string> | null {
  const wanted = pattern.split("/");
  const given = pathname.split("/");
  if (wanted.length !== given.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of wanted.entries()) {
    const value = given[index] ?? "";
    if (part.startsWith(":") && value !== "") {
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) return null;
  }
  return params;
}

/** Calls the handler of this method and path. 404 and 405 and an unexpected error have the app's error shape. */
export async function answer(routes: readonly Route[], request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const found = routes
    .flatMap((route) => {
      const params = match(route.path, pathname);
      return params === null ? [] : [{ route, params }];
    })
    // "/api/orders/open" wins over "/api/orders/:id".
    .sort((a, b) => Object.keys(a.params).length - Object.keys(b.params).length);
  if (found.length === 0) return fail("NOT_FOUND", \`Nothing answers \${request.method} \${pathname}\`, 404);
  const hit = found.find((item) => item.route.method === request.method);
  if (hit === undefined) {
    return fail("METHOD_NOT_ALLOWED", \`\${pathname} does not take \${request.method}\`, 405, { allow: found.map((item) => item.route.method).join(", ") });
  }
  try {
    return await hit.route.handler(request, { params: hit.params } as never);
  } catch (error) {
    console.error(error);
    return fail("INTERNAL", "Something went wrong.", 500);
  }
}

/** The body as text, or null when it is larger than the limit. */
async function bodyOf(incoming: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of incoming) {
    size += (part as Buffer).length;
    if (size <= MAX_BODY_BYTES) parts.push(part as Buffer);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(parts);
}

function headersOf(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined || name.startsWith(":")) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/** Node's request and response, answered by the routes. */
export async function serve(routes: readonly Route[], incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  setupCode();
  let response: Response;
  try {
    const host = /^[\\w.:\\[\\]-]+$/.test(incoming.headers.host ?? "") ? incoming.headers.host! : "localhost";
    const method = incoming.method ?? "GET";
    const body = method === "GET" || method === "HEAD" ? undefined : await bodyOf(incoming);
    if (body === null) response = fail("TOO_LARGE", "The request is too large.", 413);
    else {
      const url = new URL(\`http://\${host}\${incoming.url ?? "/"}\`);
      const headers = headersOf(incoming);
      const peer = incoming.socket.remoteAddress ?? "";
      // Only a proxy on this computer may say whom it speaks for: the last name in its list, which it added itself.
      const forwarded = THIS_COMPUTER.test(peer) ? (headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "") : "";
      headers.delete(LOCAL_HEADER);
      headers.delete(ADDRESS_HEADER);
      headers.set(ADDRESS_HEADER, forwarded || peer);
      if (THIS_COMPUTER.test(peer)) headers.set(LOCAL_HEADER, "1");
      response = await answer(routes, new Request(url, { method, headers, ...(body && body.length > 0 ? { body: new Uint8Array(body) } : {}) }));
    }
  } catch (error) {
    console.error(error);
    response = fail("BAD_REQUEST", "The request could not be read.", 400);
  }
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") outgoing.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) outgoing.setHeader("set-cookie", cookies);
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}
`;

/** src/server.ts of the starter: the route table is empty until the final wiring task fills it. */
export const SERVER_SOURCE = `import type { IncomingMessage, ServerResponse } from "node:http";
import { answer, serve, type Route } from "./http/router.ts";

/**
 * Every /api request arrives here, from dev and from preview in a Vite app, so this file starts no server of its
 * own there. Each feature's handlers are listed below by method and path. Pages are not served from this file.
 */
export const routes: readonly Route[] = [];

export const handle = (request: Request): Promise<Response> => answer(routes, request);

export async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await serve(routes, request, response);
}
`;

interface Named {
  readonly name: string;
  readonly signature: string;
}

/** Reads that a real Request does not have. */
const OTHER_READ = /\breq\.(?:body|cookies?|params|query|headers|url)\b|\brequest\.(?:cookies?|params|query)\b|\brequest\.body\.\w/;

/**
 * A task that writes a handler file and exports no handler at all, such as postOrder(db, input): the route table has
 * nothing of it to list. One message that names the exports to make.
 */
export function unnamedHandlers(
  task: { readonly featureId: string; readonly writeScope: readonly string[]; readonly contractIds: readonly string[] },
  contracts: readonly { readonly id: string; readonly producer: string; readonly method?: string; readonly route: string }[],
  exports: readonly Named[],
): string[] {
  if (!task.writeScope.some((file) => /\/(?:handlers?|api|routes)\//.test(file)) || exports.some((item) => HTTP_METHODS.test(item.name))) return [];
  const served = contracts.filter((one) => task.contractIds.includes(one.id) && one.producer === task.featureId && HTTP_METHODS.test(one.method ?? ""));
  if (served.length === 0) return [];
  const wanted = [...new Set(served.map((one) => one.method!))].map((method) => handlerSignature(method)).join(" and ");
  return [
    `This task serves ${served.map((one) => `${one.method!} ${one.route}`).join(", ")}, and none of its exports is a route handler. The route table calls an export named after the method: export ${wanted}, and let it call your other functions.`,
  ];
}

/** A sentence for each route handler of a task that the router could not call, and one for steps that read it so. */
export function handlerMisfits(exports: readonly Named[], steps: readonly { readonly detail: string }[] = []): string[] {
  const handlers = exports.filter((item) => HTTP_METHODS.test(item.name));
  const shapes = handlers
    .filter((item) => !isRequestHandler(item.signature))
    .map((item) => `Your export ${item.name} has the signature "${item.signature}". In this app a route handler is ${handlerSignature(item.name)}: change the signature and the steps to that.`);
  const read = handlers.length === 0 ? undefined : steps.map((step) => OTHER_READ.exec(step.detail)?.[0]).find((found) => found !== undefined);
  return read === undefined
    ? shapes
    : [...shapes, `Your steps read ${read}, which a handler does not get: it reads await request.json(), request.headers.get("cookie"), new URL(request.url) and context.params.`];
}

/** The same handlers, with the one form, for what no repair changed. */
export function withHandlerForm<T extends Named>(exports: readonly T[]): T[] {
  return exports.map((item) => (HTTP_METHODS.test(item.name) && !isRequestHandler(item.signature) ? { ...item, signature: handlerSignature(item.name) } : item));
}

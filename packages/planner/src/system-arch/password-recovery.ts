/**
 * An app with a password has a way back for whoever forgot it, without any e-mail: a person changes their own password,
 * whoever manages the accounts hands out a one-time reset code, and the last manager has the command EF's first setup
 * brings (phase0/password-files.ts). The design only names the routes and pages; the safe part is ready-made.
 */
import { type ArchitectureViolation, type SystemSkeleton, violation } from "./types.js";

type Contract = SystemSkeleton["contracts"][number];
type Entity = SystemSkeleton["entities"][number];

/** A route that changes or brings back a password: it takes one, and it is not the way in. */
export const RECOVERS_PASSWORD = /reset|recover|forgot|change-?_?password|password\/change/i;

const WRITE = /^(?:POST|PUT|PATCH)$/i;
const SIGN_IN_ROUTE = /\/(?:log-?in|sign-?in|sessions?)$/i;
const CURRENT = /\b(?:current|old)_?password\w*\s*\??\s*:/i;
const NEW = /\bnew_?password\w*\s*\??\s*:/i;
const ONE_TIME = /\b\w*(?:code|token)\w*\s*\??\s*:/i;
const PASSWORD = /\bpass(?:word|wort|phrase)\w*\s*\??\s*:/i;
const MAIL = /SMTP|MAIL|RESEND|SENDGRID|POSTMARK|MAILGUN|SES_/i;
const ACCOUNTS = /^(?:users?|accounts?|staff|members?|employees?|people|persons?|team|admins?)$/i;
const MANAGING_ROLE = /admin|owner|staff|manager|employee|boss|leader/i;

const body = (contract: Contract): string => contract.request_type ?? "";
const signedIn = (contract: Contract): boolean => (contract.statuses ?? []).some((status) => status.code === 401 || status.code === 403);
const isWrite = (contract: Contract): boolean => WRITE.test(contract.method ?? "");

const stem = (name: string): string => name.toLowerCase().replace(/[-_]/g, "").replace(/ies$/, "y").replace(/s$/, "");
const lastPart = (route: string): string => route.replace(/\?.*$/, "").split("/").filter((part) => part !== "" && !/^[:{]/.test(part)).at(-1) ?? "";

/** Whether somebody who is signed in looks after other people's accounts in this table. */
function managesAccounts(skeleton: SystemSkeleton, table: Entity): boolean {
  const roles = table.fields.find((field) => /^(?:role|kind|type)$|_role$/i.test(field.name))?.enum ?? [];
  if (roles.length > 1 && roles.some((role) => MANAGING_ROLE.test(String(role)))) return true;
  if (table.fields.some((field) => /^is_?admin$/i.test(field.name))) return true;
  return skeleton.contracts.some((contract) => {
    if (!/^(?:POST|PUT|PATCH|DELETE)$/i.test(contract.method ?? "") || !signedIn(contract) || CURRENT.test(body(contract)) || NEW.test(body(contract))) return false;
    const part = lastPart(contract.route ?? "");
    return stem(part) === stem(table.table) || ACCOUNTS.test(part) || contract.id === table.first_row;
  });
}

/** One message with everything that is missing; none for an app without a password sign-in of its own. */
export function passwordRecoveryViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  if (skeleton.auth.model === "none") return [];
  const signIns = skeleton.contracts.filter(
    (contract) => contract.method?.toUpperCase() === "POST" && SIGN_IN_ROUTE.test(contract.route ?? "") && PASSWORD.test(body(contract)),
  );
  const tables = skeleton.entities.filter((entity) => entity.fields.some((field) => /pass(?:word|wd)?_?(?:hash|digest)/i.test(field.name)));
  // Only an outside sign-in, or a password the owner sets in a setting: nothing of the app's own to bring back.
  if (signIns.length === 0 || (tables.length === 0 && skeleton.env_manifest.some((item) => /PASSWORD/i.test(item.name)))) return [];

  const screens = skeleton.screens ?? [];
  const called = (contract: Contract): boolean => screens.some((screen) => screen.calls.some((call) => call === contract.id || call === `${contract.method ?? ""} ${contract.route ?? ""}`));
  const missing: string[] = [];
  const has = (found: Contract[], what: string): void => {
    if (found.length === 0) missing.push(what);
    else if (!found.some(called)) missing.push(`a screen that calls ${found[0]!.id}`);
  };
  if (!tables.some((entity) => entity.fields.some((field) => field.name === "password_hash"))) {
    missing.push('the column "password_hash" in the table of the accounts (that exact name)');
  }
  if (!skeleton.entities.some((entity) => /session|sign_?ins?|logins?/i.test(entity.table) && entity.fields.some((field) => /expir|valid_until/i.test(field.name)))) {
    missing.push('a table "sessions" with the account it belongs to, a hashed random value and expires_at');
  }
  has(
    skeleton.contracts.filter((contract) => isWrite(contract) && signedIn(contract) && CURRENT.test(body(contract)) && NEW.test(body(contract))),
    'for changing one\'s own password: a contract such as PUT /api/password with request_type "{ currentPassword: string; newPassword: string }", status 401, and a place on a signed-in screen',
  );
  if (tables.some((table) => managesAccounts(skeleton, table))) {
    const mail = skeleton.env_manifest.some((item) => MAIL.test(item.name));
    has(
      skeleton.contracts.filter((contract) => contract.method?.toUpperCase() === "POST" && RECOVERS_PASSWORD.test(contract.route ?? "") && !NEW.test(body(contract)) && (signedIn(contract) || mail)),
      'for a person who forgot theirs: a contract such as POST /api/password-resets where whoever manages the accounts (status 401 and 403) makes a one-time reset code for one account, shown once on their screen to hand over',
    );
    has(
      skeleton.contracts.filter((contract) => isWrite(contract) && RECOVERS_PASSWORD.test(contract.route ?? "") && !signedIn(contract) && ONE_TIME.test(body(contract)) && NEW.test(body(contract))),
      'a public contract such as POST /api/password-resets/use with request_type "{ code: string; newPassword: string }" and one 400 answer for every code that does not work, with a public page /reset-password linked from the sign-in page ("I have a reset code")',
    );
  }
  if (missing.length === 0) return [];
  return [
    violation(
      "password_recovery_missing",
      `People sign in with a password, and somebody who forgets it must get back in without e-mail. Add, inside the feature that owns the sign-in (no new feature): ${missing.join("; ")}. Hashing, reset codes (1 hour, single use, stored only as a hash, ending the person's sessions) and the command "npm run reset-password" for the last manager are ready-made in the first setup: design no table and no task for them.`,
      signIns.map((contract) => contract.id),
    ),
  ];
}

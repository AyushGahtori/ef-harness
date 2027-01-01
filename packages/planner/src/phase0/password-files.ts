/**
 * What an app with a password sign-in of its own gets from the first setup: one way to store and check passwords,
 * one-time reset codes, and the command for the last manager. Decided here so that no task invents its own.
 * The sources use no template literals, so they can be kept in one here.
 */
export const PASSWORD_MODULE = "src/db/password.ts";
export const RESET_SCRIPT = "scripts/reset-password.mjs";
export const RESET_COMMAND = "node --experimental-strip-types " + RESET_SCRIPT;

const PASSWORD_SOURCE = String.raw`/** Passwords and the ways back after a forgotten one. Do not build a second way to hash or to reset. */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
export const RESET_CODE_MINUTES = 60;
export const MAX_WRONG_TRIES = 5;
export const WRONG_TRY_MINUTES = 15;

export const isAcceptablePassword = (password: unknown): password is string =>
  typeof password === "string" && password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;

const derive = (password: string, salt: Buffer): Buffer => scryptSync(password.normalize("NFKC"), salt, 32);

/** What is stored in password_hash. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return "scrypt$" + salt.toString("hex") + "$" + derive(password, salt).toString("hex");
}

/** Takes as long for an account that does not exist (pass null) as for a wrong password. */
export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  const parts = String(stored ?? "").split("$");
  const known = parts.length === 3 && parts[0] === "scrypt" && parts[2]!.length === 64;
  const given = derive(String(password).slice(0, MAX_PASSWORD_LENGTH), known ? Buffer.from(parts[1]!, "hex") : Buffer.alloc(16));
  const wanted = known ? Buffer.from(parts[2]!, "hex") : Buffer.alloc(32);
  const same = wanted.length === given.length && timingSafeEqual(given, wanted);
  return known && same;
}

interface Column {
  readonly name: string;
  readonly pk: number;
}

const columnsOf = (db: DatabaseSync, table: string): Column[] => db.prepare('PRAGMA table_info("' + table + '")').all() as unknown as Column[];

const tableNames = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as unknown as { name: string }[])
    .map((row) => row.name)
    .filter((name) => /^\w+$/.test(name));

/** The tables with accounts: those with a password_hash. */
export const accountTables = (db: DatabaseSync): string[] =>
  tableNames(db).filter((table) => columnsOf(db, table).some((column) => column.name === "password_hash"));

function idColumn(db: DatabaseSync, table: string): string {
  if (!accountTables(db).includes(table)) throw new Error(table + " is no table with passwords");
  return columnsOf(db, table).find((column) => column.pk === 1)?.name ?? "id";
}

function storedHash(db: DatabaseSync, table: string, accountId: string | number): { password_hash: string | null } | undefined {
  const id = idColumn(db, table);
  return db.prepare('SELECT password_hash FROM "' + table + '" WHERE "' + id + '" = ?').get(accountId) as { password_hash: string | null } | undefined;
}

/**
 * Ends every sign-in of this account. Only tables that hold sign-ins are touched: named for sessions or logins, with an
 * expiry column. A table of classes or workouts that happens to be called "sessions" is left alone.
 */
export function endSessions(db: DatabaseSync, table: string, accountId: string | number): void {
  idColumn(db, table);
  const accounts = accountTables(db);
  const single = table.replace(/ies$/, "y").replace(/s$/, "");
  for (const name of tableNames(db).filter((one) => /session|sign_?ins?|logins?/i.test(one) && !accounts.includes(one))) {
    const columns = columnsOf(db, name).map((column) => column.name);
    if (!columns.some((column) => /expir|valid_until/i.test(column))) continue;
    const links = db.prepare('PRAGMA foreign_key_list("' + name + '")').all() as unknown as { table: string; from: string }[];
    const linked = links.filter((link) => link.table === table).map((link) => link.from);
    // Sign-ins of another kind of account are not this one's.
    if (linked.length === 0 && links.some((link) => accounts.includes(link.table))) continue;
    const owner = linked.length > 0 ? linked : columns.filter((column) => ["account_id", "user_id", single + "_id", "accountId", "userId"].includes(column)).slice(0, 1);
    if (owner.length > 0) {
      for (const column of owner) db.prepare('DELETE FROM "' + name + '" WHERE "' + column + '" = ?').run(accountId);
    } else if (columns.some((column) => /token|hash|secret/i.test(column))) {
      // Nothing says whose they are (one owner, one password): all of them end.
      db.prepare('DELETE FROM "' + name + '"').run();
    }
  }
}

function inOneStep<T>(db: DatabaseSync, work: () => T): T {
  db.exec("SAVEPOINT ef_password");
  try {
    const result = work();
    db.exec("RELEASE ef_password");
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO ef_password");
    db.exec("RELEASE ef_password");
    throw error;
  }
}

/** Sets the password and ends the account's sign-ins and open reset codes. False when there is no such account. */
export function setPassword(db: DatabaseSync, table: string, accountId: string | number, password: string): boolean {
  const id = idColumn(db, table);
  const hash = hashPassword(password);
  return inOneStep(db, () => {
    const done = db.prepare('UPDATE "' + table + '" SET password_hash = ? WHERE "' + id + '" = ?').run(hash, accountId);
    if (Number(done.changes) !== 1) return false;
    resetTable(db);
    db.prepare("DELETE FROM ef_password_resets WHERE account_table = ? AND account_id = ?").run(table, String(accountId));
    endSessions(db, table, accountId);
    return true;
  });
}

const wrongTries = new Map<string, number[]>();

/**
 * A signed-in person changes their own password. It ends every sign-in of the account, this one too: the handler then
 * signs the person in anew and sends that cookie. Wrong old passwords are limited per account.
 */
export function changePassword(
  db: DatabaseSync,
  input: { table: string; accountId: string | number; currentPassword: string; newPassword: string; nowUtc: string },
): "changed" | "wrong" | "too_short" | "too_many" {
  const key = input.table + ":" + String(input.accountId);
  const now = Date.parse(input.nowUtc);
  const recent = (wrongTries.get(key) ?? []).filter((at) => now - at < WRONG_TRY_MINUTES * 60_000);
  if (recent.length >= MAX_WRONG_TRIES) return "too_many";
  if (!verifyPassword(input.currentPassword, storedHash(db, input.table, input.accountId)?.password_hash)) {
    wrongTries.set(key, [...recent, now]);
    return "wrong";
  }
  if (!isAcceptablePassword(input.newPassword)) return "too_short";
  wrongTries.delete(key);
  return setPassword(db, input.table, input.accountId, input.newPassword) ? "changed" : "wrong";
}

function resetTable(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS ef_password_resets (code_hash TEXT PRIMARY KEY, account_table TEXT NOT NULL, account_id TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT)");
}

// No I, L, O or U, so a code read aloud or written down is not mistaken.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const plainCode = (code: string): string => String(code).slice(0, 100).toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
const codeHash = (code: string): string => createHash("sha256").update(plainCode(code)).digest("hex");

/**
 * A one-time code for this account, for one hour; an earlier one stops working. Only someone who manages accounts may
 * call this (the handler checks it). Show the code once, to hand over; never log it. Null when there is no such account.
 */
export function createResetCode(db: DatabaseSync, table: string, accountId: string | number, nowUtc: string): string | null {
  if (storedHash(db, table, accountId) === undefined) return null;
  const code = [...randomBytes(20)].map((byte) => ALPHABET[byte % 32]).join("").replace(/(.{5})(?=.)/g, "$1-");
  const expires = new Date(Date.parse(nowUtc) + RESET_CODE_MINUTES * 60_000).toISOString();
  inOneStep(db, () => {
    resetTable(db);
    db.prepare("DELETE FROM ef_password_resets WHERE (account_table = ? AND account_id = ?) OR expires_at <= ?").run(table, String(accountId), nowUtc);
    db.prepare("INSERT INTO ef_password_resets (code_hash, account_table, account_id, expires_at) VALUES (?, ?, ?, ?)").run(codeHash(code), table, String(accountId), expires);
  });
  return code;
}

/**
 * Uses a code, once. "invalid" says nothing about why: unknown, used, expired or no such account are one answer.
 * Anyone may send this, so the handler starts with tooManySaves. The person signs in with the new password afterwards.
 */
export function resetPassword(db: DatabaseSync, input: { code: string; newPassword: string; nowUtc: string }): "changed" | "invalid" | "too_short" {
  if (!isAcceptablePassword(input.newPassword)) return "too_short";
  return inOneStep(db, () => {
    resetTable(db);
    const hash = codeHash(input.code);
    const row = db.prepare("SELECT account_table, account_id FROM ef_password_resets WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?").get(hash, input.nowUtc) as
      | { account_table: string; account_id: string }
      | undefined;
    if (row === undefined) return "invalid";
    db.prepare("UPDATE ef_password_resets SET used_at = ? WHERE code_hash = ?").run(input.nowUtc, hash);
    const id = idColumn(db, row.account_table);
    const account = db.prepare('SELECT "' + id + '" AS id FROM "' + row.account_table + '" WHERE CAST("' + id + '" AS TEXT) = ?').get(row.account_id) as { id: string | number } | undefined;
    if (account === undefined) return "invalid";
    db.prepare('UPDATE "' + row.account_table + '" SET password_hash = ? WHERE "' + id + '" = ?').run(hashPassword(input.newPassword), account.id);
    endSessions(db, row.account_table, account.id);
    return "changed";
  });
}

export interface Account {
  readonly table: string;
  readonly id: string | number;
  readonly name: string;
}

/** Every account with the word a person knows it by. */
export function listAccounts(db: DatabaseSync): Account[] {
  return accountTables(db).flatMap((table) => {
    const columns = columnsOf(db, table).map((column) => column.name);
    const id = idColumn(db, table);
    const known = ["email", "username", "login", "name", "display_name", "full_name"].find((column) => columns.includes(column)) ?? id;
    const rows = db.prepare('SELECT "' + id + '" AS id, "' + known + '" AS name FROM "' + table + '"').all() as unknown as { id: string | number; name: unknown }[];
    return rows.map((row) => ({ table, id: row.id, name: String(row.name ?? row.id) }));
  });
}
`;

const SCRIPT_SOURCE = String.raw`// For whoever runs the app: sets a new password for one account, on the computer where the app's data is.
// Use it when nobody who could make a reset code can sign in any more: npm run reset-password -- "name or e-mail"
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { isAcceptablePassword, listAccounts, MIN_PASSWORD_LENGTH, setPassword } from "../src/db/password.ts";

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const file = process.env.DATABASE_FILE || path.join("db", "app.sqlite");
if (!existsSync(file)) stop("There is no data file at " + file + ". Run this in the app's folder, on the computer where the app runs.");
const database = new DatabaseSync(file);
database.exec("PRAGMA busy_timeout = 5000");

const accounts = listAccounts(database);
const wanted = process.argv.slice(2).join(" ").trim().toLowerCase();
const found = wanted === "" ? accounts : accounts.filter((account) => account.name.trim().toLowerCase() === wanted || String(account.id).toLowerCase() === wanted);
if (accounts.length === 0) stop("There is no account yet. Open the app and set it up.");
if (found.length !== 1) {
  stop((found.length === 0 ? "No account is called that." : "Say which account.") + " The accounts:\n" + accounts.map((account) => "  " + account.name + " (" + account.table + ", " + account.id + ")").join("\n") + "\nFor example: npm run reset-password -- \"" + accounts[0].name + "\"");
}

// What is typed is not shown.
let hidden = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const lines = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
process.stdout.write("New password for " + found[0].name + " (at least " + MIN_PASSWORD_LENGTH + " characters): ");
hidden = true;
const password = await new Promise((done) => {
  lines.once("line", done);
  lines.once("close", () => done(""));
});
lines.close();
process.stdout.write("\n");
if (!isAcceptablePassword(password)) stop("Nothing was changed: the password needs at least " + MIN_PASSWORD_LENGTH + " characters.");
setPassword(database, found[0].table, found[0].id, password);
database.close();
console.log("The password is changed. Whoever was signed in with this account has to sign in again.");
`;

export const PASSWORD_FILES: Readonly<Record<string, string>> = { [PASSWORD_MODULE]: PASSWORD_SOURCE, [RESET_SCRIPT]: SCRIPT_SOURCE };

export const PASSWORD_README = [
  "",
  "## A forgotten password",
  "",
  "- Signed in, you change your own password in the app.",
  "- Somebody else forgot theirs: whoever manages the accounts makes a one-time reset code in the app and hands it over. It works once, for one hour.",
  "- Nobody who could do that can sign in any more: on the computer the app runs on, in the app's folder, run `npm run reset-password -- \"name or e-mail\"` and type the new password.",
  "",
].join("\n");

/** Whether the planned tables keep passwords. */
export const keepsPasswords = (schemaSql: string): boolean => /^\s*"?password_hash"?\s+\w/im.test(schemaSql);

import { createRequire as __efCreateRequire } from "node:module";
import { fileURLToPath as __efFileURLToPath } from "node:url";
import { dirname as __efDirname } from "node:path";
const require = __efCreateRequire(import.meta.url);
const __filename = __efFileURLToPath(import.meta.url);
const __dirname = __efDirname(__filename);
import { pathToFileURL as __efPathToFileURL } from "node:url";
const __efAt = (relative) => new URL(relative, import.meta.url).href;
const __efFrom = (from, name) => {
  try { return __efPathToFileURL(__efCreateRequire(from).resolve(name)).href; } catch { return name; }
};
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// dist/bootstrap/l0-scan-worker.js
import { parentPort, workerData } from "node:worker_threads";

// ../../packages/brownfield/dist/l0-scan/index.js
var l0_scan_exports = {};
__export(l0_scan_exports, {
  BrownfieldL0RepoScanner: () => BrownfieldL0RepoScanner,
  GitChurnHotspotAnalyzer: () => GitChurnHotspotAnalyzer,
  InMemoryKnowledgeGraphRepo: () => InMemoryKnowledgeGraphRepo,
  InMemoryStateMetaStore: () => InMemoryStateMetaStore,
  MonorepoWorkspacePicker: () => MonorepoWorkspacePicker,
  ObservedRepoFactsPersister: () => ObservedRepoFactsPersister,
  SafetyScanner: () => SafetyScanner,
  StackAndFrameworkDetector: () => StackAndFrameworkDetector,
  collectL0Snapshot: () => collectL0Snapshot,
  createMinGitRepoInspector: () => createMinGitRepoInspector,
  isSensitivePath: () => isSensitivePath,
  isTooBroadToScan: () => isTooBroadToScan,
  openSqliteObservedFacts: () => openSqliteObservedFacts
});

// ../../packages/brownfield/dist/l0-scan/brownfield-l0-repo-scanner.js
import fs16 from "node:fs";
import path14 from "node:path";

// ../../packages/brownfield/dist/l0-scan/docs-inventory.js
import fs from "node:fs";
import path from "node:path";
var DOC_NAMES = /* @__PURE__ */ new Set(["README.md", "ARCHITECTURE.md", "AGENTS.md", "CLAUDE.md"]);
function countLines(text2) {
  if (text2.length === 0)
    return 0;
  return text2.split(/\r?\n/).length;
}
function isDocFile(rel) {
  const base = path.posix.basename(rel);
  if (DOC_NAMES.has(base))
    return true;
  if (rel.startsWith("docs/") && rel.endsWith(".md"))
    return true;
  return false;
}
function inventoryDocs(root, files, git, isGit) {
  const docCandidates = files.filter((file) => !file.isBinary && isDocFile(file.path));
  const docs = [];
  for (const file of docCandidates) {
    const full = path.join(root, file.path);
    let text2 = "";
    try {
      text2 = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const lastCommitIso = isGit && docCandidates.length < 80 ? git.logLastCommitForFile(root, file.path) : isGit ? null : null;
    docs.push({
      path: file.path,
      bytes: file.bytes,
      lines: countLines(text2),
      lastCommitIso
    });
  }
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

// ../../packages/brownfield/dist/l0-scan/git-exec.js
import { spawnSync } from "node:child_process";
import path9 from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// ../../packages/git-engine/dist/runner/paths.js
function definedEnv(env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string")
      clean[key] = value;
  }
  return clean;
}
function scrubGitEnv(env) {
  return {
    ...definedEnv(env),
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never"
  };
}

// ../../packages/git-engine/dist/safety-scan/types.js
var LARGE_FILE_BYTES = 50 * 1024 * 1024;
var TEXT_SCAN_LIMIT_BYTES = 50 * 1024 * 1024;
var BINARY_SNIFF_BYTES = 8 * 1024;

// ../../packages/git-engine/dist/safety-scan/secret-rules.js
var FIXTURE_MARKER = ["test-fixture", "-not-secret"].join("");
var PKCS12_OID = Buffer.from([42, 134, 72, 134, 247, 13, 1, 12]);

// ../../packages/git-engine/dist/safety-scan/scanner.js
var FIXTURE_MARKER2 = ["test-fixture", "-not-secret"].join("");

// ../../packages/git-engine/dist/snapshots/types.js
var LARGE_FILE_BYTES2 = 50 * 1024 * 1024;

// ../../packages/git-engine/dist/snapshots/safety-scan.js
var TEXT_SCAN_LIMIT = 1024 * 1024;
var FIXTURE_MARKER3 = ["test-fixture", "-not-secret"].join("");

// ../../packages/git-engine/dist/worktrees/types.js
var FAILED_SLOT_RETENTION_MS = 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/driver/errors.js
var AttachedDatabaseForbiddenError = class extends Error {
  code = "ATTACH_FORBIDDEN";
  constructor() {
    super("ATTACH DATABASE is forbidden. No transaction may span two database files.");
    this.name = "AttachedDatabaseForbiddenError";
  }
};
var WalModeRequiredError = class extends Error {
  location;
  journalMode;
  code = "WAL_MODE_REQUIRED";
  constructor(location, journalMode) {
    super(`SQLite did not enter WAL journal mode for ${location} (journal_mode=${journalMode}).`);
    this.location = location;
    this.journalMode = journalMode;
    this.name = "WalModeRequiredError";
  }
};
var PragmaMismatchError = class extends Error {
  pragma;
  expected;
  actual;
  code = "PRAGMA_MISMATCH";
  constructor(pragma, expected, actual) {
    super(`PRAGMA ${pragma} is ${String(actual)}, expected ${String(expected)}.`);
    this.pragma = pragma;
    this.expected = expected;
    this.actual = actual;
    this.name = "PragmaMismatchError";
  }
};
var DeferredBeginForbiddenError = class extends Error {
  code = "DEFERRED_BEGIN_FORBIDDEN";
  constructor() {
    super("Write transactions must start with BEGIN IMMEDIATE, never deferred BEGIN.");
    this.name = "DeferredBeginForbiddenError";
  }
};
var NestedImmediateTransactionError = class extends Error {
  code = "NESTED_IMMEDIATE_TRANSACTION";
  constructor() {
    super("Nested BEGIN IMMEDIATE is forbidden. Use a SAVEPOINT inside the open write transaction.");
    this.name = "NestedImmediateTransactionError";
  }
};
var ForeignKeyConstraintError = class extends Error {
  diagnostics;
  code = "SQLITE_CONSTRAINT_FOREIGNKEY";
  errcode = 787;
  constructor(diagnostics, cause) {
    const detail = diagnostics.length === 0 ? "FOREIGN KEY constraint failed at COMMIT." : `FOREIGN KEY constraint failed at COMMIT: ${diagnostics.map((row) => `${row.table} row ${String(row.rowid)} -> ${row.parent} (${String(row.fkid)})`).join("; ")}.`;
    super(detail, cause instanceof Error ? { cause } : void 0);
    this.diagnostics = diagnostics;
    this.name = "ForeignKeyConstraintError";
  }
};
var SqliteBusyError = class extends Error {
  attempts;
  code = "SQLITE_BUSY";
  errcode = 5;
  constructor(attempts, cause) {
    super(`SQLite remained locked after ${attempts} whole-transaction attempts.`, {
      cause: cause instanceof Error ? cause : void 0
    });
    this.attempts = attempts;
    this.name = "SqliteBusyError";
  }
};
var ConnectionClosedError = class extends Error {
  code = "CONNECTION_CLOSED";
  constructor() {
    super("SQLite connection is closed.");
    this.name = "ConnectionClosedError";
  }
};
var StatementFinalizedError = class extends Error {
  code = "STATEMENT_FINALIZED";
  constructor() {
    super("SQLite statement is finalized.");
    this.name = "StatementFinalizedError";
  }
};
var UnknownQueryError = class extends Error {
  queryName;
  code = "UNKNOWN_QUERY";
  constructor(queryName) {
    super(`Unknown query "${queryName}". Names come from schema/queries.sql.`);
    this.queryName = queryName;
    this.name = "UnknownQueryError";
  }
};
var DuplicateQueryNameError = class extends Error {
  queryName;
  code = "DUPLICATE_QUERY";
  constructor(queryName) {
    super(`Query "${queryName}" is declared more than once in schema/queries.sql.`);
    this.queryName = queryName;
    this.name = "DuplicateQueryNameError";
  }
};
var ParameterMismatchError = class extends Error {
  expected;
  missing;
  extra;
  code = "PARAMETER_MISMATCH";
  queryName;
  constructor(expected, missing, extra, queryName) {
    const target = queryName === void 0 ? "statement" : `query "${queryName}"`;
    const parts = [
      missing.length > 0 ? `missing ${missing.join(", ")}` : "",
      extra.length > 0 ? `unexpected ${extra.join(", ")}` : ""
    ].filter((part) => part !== "");
    super(`Parameter mismatch for ${target}: ${parts.join("; ")}.`);
    this.expected = expected;
    this.missing = missing;
    this.extra = extra;
    this.name = "ParameterMismatchError";
    if (queryName !== void 0)
      this.queryName = queryName;
  }
};
var ReaderBudgetError = class extends Error {
  code = "READER_BUDGET";
  constructor(message) {
    super(message);
    this.name = "ReaderBudgetError";
  }
};
var ReaderTimeoutError = class extends Error {
  timeoutMs;
  readerClass;
  code = "READER_TIMEOUT";
  constructor(timeoutMs, readerClass) {
    super(`Read-only ${readerClass} query exceeded ${timeoutMs} ms and its worker was recycled.`);
    this.timeoutMs = timeoutMs;
    this.readerClass = readerClass;
    this.name = "ReaderTimeoutError";
  }
};
function sqliteErrcode(error) {
  if (typeof error !== "object" || error === null || !("errcode" in error))
    return void 0;
  const value = error.errcode;
  return typeof value === "number" ? value : void 0;
}
function isSqliteBusy(error) {
  const errcode = sqliteErrcode(error);
  if (errcode !== void 0 && (errcode & 255) === 5)
    return true;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String(error.code);
    if (code === "SQLITE_BUSY" || code === "ERR_SQLITE_BUSY")
      return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /database is locked|sqlite_busy/i.test(message);
}
function isForeignKeyConstraint(error) {
  const errcode = sqliteErrcode(error);
  if (errcode === 787)
    return true;
  const message = error instanceof Error ? error.message : "";
  return /foreign key constraint failed/i.test(message);
}

// ../../packages/db/dist/driver/backend.js
import { constants, DatabaseSync } from "node:sqlite";

// ../../packages/db/dist/driver/values.js
function isPositionalParams(params) {
  return Array.isArray(params);
}
var MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
var MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
function normalizeCell(value) {
  if (typeof value === "bigint")
    return normalizeInteger(value);
  if (value instanceof Uint8Array)
    return value;
  if (Array.isArray(value))
    return value.map((item) => normalizeCell(item));
  if (value !== null && typeof value === "object") {
    const plain = {};
    for (const key of Object.keys(value)) {
      plain[key] = normalizeCell(Reflect.get(value, key));
    }
    return plain;
  }
  return value;
}
function normalizeRunResult(result) {
  return {
    changes: expectSafeCount(result.changes),
    lastInsertRowid: normalizeInteger(result.lastInsertRowid)
  };
}
function firstCell(row) {
  if (row === null || row === void 0)
    return void 0;
  if (Array.isArray(row))
    return firstCell(row[0]);
  if (typeof row !== "object")
    return row;
  const values = Object.values(row);
  return values[0];
}
function pragmaEquals(actual, expected) {
  if (typeof expected === "string")
    return String(actual).toLowerCase() === expected.toLowerCase();
  if (typeof actual === "bigint")
    return actual === BigInt(expected);
  if (typeof actual === "number")
    return actual === expected;
  if (typeof actual === "string" && actual.trim() !== "" && Number(actual) === expected)
    return true;
  return false;
}
function normalizeInteger(value) {
  if (typeof value === "bigint") {
    if (value <= MAX_SAFE && value >= MIN_SAFE)
      return Number(value);
    return value;
  }
  if (!Number.isSafeInteger(value)) {
    throw new Error("SQLite integer was coerced through an unsafe JavaScript number.");
  }
  return value;
}
function expectSafeCount(value) {
  const normalized = normalizeInteger(value);
  if (typeof normalized !== "number") {
    throw new Error("SQLite changes count does not fit in a safe JavaScript integer.");
  }
  return normalized;
}

// ../../packages/db/dist/driver/backend.js
function createNodeSqliteBackend(options) {
  const allowVacuum = options.allowVacuum === true;
  const db = new DatabaseSync(options.location, {
    readOnly: options.readOnly,
    timeout: options.timeoutMs,
    readBigInts: true,
    allowBareNamedParameters: true,
    allowUnknownNamedParameters: false,
    defensive: true,
    // `VACUUM` needs one attach slot for its rebuild database; everything else gets zero.
    limits: { attach: allowVacuum ? 1 : 0 }
  });
  if (typeof db.setAuthorizer === "function") {
    db.setAuthorizer((actionCode, filename) => {
      if (actionCode !== constants.SQLITE_ATTACH)
        return constants.SQLITE_OK;
      return allowVacuum && (filename === "" || filename === void 0) ? constants.SQLITE_OK : constants.SQLITE_DENY;
    });
  }
  return new NodeSqliteBackend(db);
}
var NodeSqliteBackend = class {
  db;
  constructor(db) {
    this.db = db;
  }
  get open() {
    return this.db.isOpen;
  }
  get inTransaction() {
    return this.db.isTransaction;
  }
  exec(sql) {
    this.db.exec(sql);
  }
  prepare(sql) {
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    statement.setAllowBareNamedParameters(true);
    statement.setAllowUnknownNamedParameters(false);
    return new NodeSqliteStatement(statement, sql);
  }
  pragma(sql) {
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.get();
  }
  registerFunction(name, fn, options) {
    this.db.function(name, { deterministic: options.deterministic }, sqliteCallback(fn));
  }
  close() {
    if (this.db.isOpen)
      this.db.close();
  }
};
var NodeSqliteStatement = class {
  statement;
  sql;
  constructor(statement, sql) {
    this.statement = statement;
    this.sql = sql;
  }
  get(params) {
    return bindStatement(params, {
      none: () => this.statement.get(),
      positional: (values) => this.statement.get(...values),
      named: (values) => this.statement.get(values)
    });
  }
  all(params) {
    return bindStatement(params, {
      none: () => this.statement.all(),
      positional: (values) => this.statement.all(...values),
      named: (values) => this.statement.all(values)
    });
  }
  run(params) {
    return bindStatement(params, {
      none: () => this.statement.run(),
      positional: (values) => this.statement.run(...values),
      named: (values) => this.statement.run(values)
    });
  }
  iterate(params) {
    return bindStatement(params, {
      none: () => this.statement.iterate(),
      positional: (values) => this.statement.iterate(...values),
      named: (values) => this.statement.iterate(values)
    });
  }
  dispose() {
    const disposable = this.statement;
    disposable[Symbol.dispose]?.();
  }
};
function bindStatement(params, calls) {
  if (params === void 0)
    return calls.none();
  if (Array.isArray(params))
    return calls.positional([...params]);
  return calls.named(params);
}
function sqliteCallback(fn) {
  const callback = (...args) => coerceFunctionResult(fn(...args));
  Object.defineProperty(callback, "length", { value: fn.length });
  return callback;
}
function coerceFunctionResult(result) {
  if (result === void 0 || result === null)
    return null;
  if (typeof result === "string" || typeof result === "number" || typeof result === "bigint")
    return result;
  if (result instanceof Uint8Array)
    return result;
  return String(result);
}

// ../../packages/shared-contracts/dist/index.js
import path2 from "node:path";
import { fileURLToPath } from "node:url";

// ../../packages/shared-contracts/dist/canonical/errors.js
var CanonicalizationError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "CanonicalizationError";
    this.code = code;
  }
};

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/external.js
var external_exports = {};
__export(external_exports, {
  BRAND: () => BRAND,
  DIRTY: () => DIRTY,
  EMPTY_PATH: () => EMPTY_PATH,
  INVALID: () => INVALID,
  NEVER: () => NEVER,
  OK: () => OK,
  ParseStatus: () => ParseStatus,
  Schema: () => ZodType,
  ZodAny: () => ZodAny,
  ZodArray: () => ZodArray,
  ZodBigInt: () => ZodBigInt,
  ZodBoolean: () => ZodBoolean,
  ZodBranded: () => ZodBranded,
  ZodCatch: () => ZodCatch,
  ZodDate: () => ZodDate,
  ZodDefault: () => ZodDefault,
  ZodDiscriminatedUnion: () => ZodDiscriminatedUnion,
  ZodEffects: () => ZodEffects,
  ZodEnum: () => ZodEnum,
  ZodError: () => ZodError,
  ZodFirstPartyTypeKind: () => ZodFirstPartyTypeKind,
  ZodFunction: () => ZodFunction,
  ZodIntersection: () => ZodIntersection,
  ZodIssueCode: () => ZodIssueCode,
  ZodLazy: () => ZodLazy,
  ZodLiteral: () => ZodLiteral,
  ZodMap: () => ZodMap,
  ZodNaN: () => ZodNaN,
  ZodNativeEnum: () => ZodNativeEnum,
  ZodNever: () => ZodNever,
  ZodNull: () => ZodNull,
  ZodNullable: () => ZodNullable,
  ZodNumber: () => ZodNumber,
  ZodObject: () => ZodObject,
  ZodOptional: () => ZodOptional,
  ZodParsedType: () => ZodParsedType,
  ZodPipeline: () => ZodPipeline,
  ZodPromise: () => ZodPromise,
  ZodReadonly: () => ZodReadonly,
  ZodRecord: () => ZodRecord,
  ZodSchema: () => ZodType,
  ZodSet: () => ZodSet,
  ZodString: () => ZodString,
  ZodSymbol: () => ZodSymbol,
  ZodTransformer: () => ZodEffects,
  ZodTuple: () => ZodTuple,
  ZodType: () => ZodType,
  ZodUndefined: () => ZodUndefined,
  ZodUnion: () => ZodUnion,
  ZodUnknown: () => ZodUnknown,
  ZodVoid: () => ZodVoid,
  addIssueToContext: () => addIssueToContext,
  any: () => anyType,
  array: () => arrayType,
  bigint: () => bigIntType,
  boolean: () => booleanType,
  coerce: () => coerce,
  custom: () => custom,
  date: () => dateType,
  datetimeRegex: () => datetimeRegex,
  defaultErrorMap: () => en_default,
  discriminatedUnion: () => discriminatedUnionType,
  effect: () => effectsType,
  enum: () => enumType,
  function: () => functionType,
  getErrorMap: () => getErrorMap,
  getParsedType: () => getParsedType,
  instanceof: () => instanceOfType,
  intersection: () => intersectionType,
  isAborted: () => isAborted,
  isAsync: () => isAsync,
  isDirty: () => isDirty,
  isValid: () => isValid,
  late: () => late,
  lazy: () => lazyType,
  literal: () => literalType,
  makeIssue: () => makeIssue,
  map: () => mapType,
  nan: () => nanType,
  nativeEnum: () => nativeEnumType,
  never: () => neverType,
  null: () => nullType,
  nullable: () => nullableType,
  number: () => numberType,
  object: () => objectType,
  objectUtil: () => objectUtil,
  oboolean: () => oboolean,
  onumber: () => onumber,
  optional: () => optionalType,
  ostring: () => ostring,
  pipeline: () => pipelineType,
  preprocess: () => preprocessType,
  promise: () => promiseType,
  quotelessJson: () => quotelessJson,
  record: () => recordType,
  set: () => setType,
  setErrorMap: () => setErrorMap,
  strictObject: () => strictObjectType,
  string: () => stringType,
  symbol: () => symbolType,
  transformer: () => effectsType,
  tuple: () => tupleType,
  undefined: () => undefinedType,
  union: () => unionType,
  unknown: () => unknownType,
  util: () => util,
  void: () => voidType
});

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/helpers/util.js
var util;
(function(util2) {
  util2.assertEqual = (_) => {
  };
  function assertIs(_arg) {
  }
  util2.assertIs = assertIs;
  function assertNever2(_x) {
    throw new Error();
  }
  util2.assertNever = assertNever2;
  util2.arrayToEnum = (items) => {
    const obj = {};
    for (const item of items) {
      obj[item] = item;
    }
    return obj;
  };
  util2.getValidEnumValues = (obj) => {
    const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
    const filtered = {};
    for (const k of validKeys) {
      filtered[k] = obj[k];
    }
    return util2.objectValues(filtered);
  };
  util2.objectValues = (obj) => {
    return util2.objectKeys(obj).map(function(e) {
      return obj[e];
    });
  };
  util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object) => {
    const keys = [];
    for (const key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        keys.push(key);
      }
    }
    return keys;
  };
  util2.find = (arr, checker) => {
    for (const item of arr) {
      if (checker(item))
        return item;
    }
    return void 0;
  };
  util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
  function joinValues(array, separator = " | ") {
    return array.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
  }
  util2.joinValues = joinValues;
  util2.jsonStringifyReplacer = (_, value) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  };
})(util || (util = {}));
var objectUtil;
(function(objectUtil2) {
  objectUtil2.mergeShapes = (first, second) => {
    return {
      ...first,
      ...second
      // second overwrites first
    };
  };
})(objectUtil || (objectUtil = {}));
var ZodParsedType = util.arrayToEnum([
  "string",
  "nan",
  "number",
  "integer",
  "float",
  "boolean",
  "date",
  "bigint",
  "symbol",
  "function",
  "undefined",
  "null",
  "array",
  "object",
  "unknown",
  "promise",
  "void",
  "never",
  "map",
  "set"
]);
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return ZodParsedType.undefined;
    case "string":
      return ZodParsedType.string;
    case "number":
      return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
    case "boolean":
      return ZodParsedType.boolean;
    case "function":
      return ZodParsedType.function;
    case "bigint":
      return ZodParsedType.bigint;
    case "symbol":
      return ZodParsedType.symbol;
    case "object":
      if (Array.isArray(data)) {
        return ZodParsedType.array;
      }
      if (data === null) {
        return ZodParsedType.null;
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return ZodParsedType.promise;
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return ZodParsedType.map;
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return ZodParsedType.set;
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return ZodParsedType.date;
      }
      return ZodParsedType.object;
    default:
      return ZodParsedType.unknown;
  }
};

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/ZodError.js
var ZodIssueCode = util.arrayToEnum([
  "invalid_type",
  "invalid_literal",
  "custom",
  "invalid_union",
  "invalid_union_discriminator",
  "invalid_enum_value",
  "unrecognized_keys",
  "invalid_arguments",
  "invalid_return_type",
  "invalid_date",
  "invalid_string",
  "too_small",
  "too_big",
  "invalid_intersection_types",
  "not_multiple_of",
  "not_finite"
]);
var quotelessJson = (obj) => {
  const json = JSON.stringify(obj, null, 2);
  return json.replace(/"([^"]+)":/g, "$1:");
};
var ZodError = class _ZodError extends Error {
  get errors() {
    return this.issues;
  }
  constructor(issues) {
    super();
    this.issues = [];
    this.addIssue = (sub) => {
      this.issues = [...this.issues, sub];
    };
    this.addIssues = (subs = []) => {
      this.issues = [...this.issues, ...subs];
    };
    const actualProto = new.target.prototype;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, actualProto);
    } else {
      this.__proto__ = actualProto;
    }
    this.name = "ZodError";
    this.issues = issues;
  }
  format(_mapper) {
    const mapper = _mapper || function(issue) {
      return issue.message;
    };
    const fieldErrors = { _errors: [] };
    const processError = (error) => {
      for (const issue of error.issues) {
        if (issue.code === "invalid_union") {
          issue.unionErrors.map(processError);
        } else if (issue.code === "invalid_return_type") {
          processError(issue.returnTypeError);
        } else if (issue.code === "invalid_arguments") {
          processError(issue.argumentsError);
        } else if (issue.path.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < issue.path.length) {
            const el = issue.path[i];
            const terminal = i === issue.path.length - 1;
            if (!terminal) {
              curr[el] = curr[el] || { _errors: [] };
            } else {
              curr[el] = curr[el] || { _errors: [] };
              curr[el]._errors.push(mapper(issue));
            }
            curr = curr[el];
            i++;
          }
        }
      }
    };
    processError(this);
    return fieldErrors;
  }
  static assert(value) {
    if (!(value instanceof _ZodError)) {
      throw new Error(`Not a ZodError: ${value}`);
    }
  }
  toString() {
    return this.message;
  }
  get message() {
    return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
  }
  get isEmpty() {
    return this.issues.length === 0;
  }
  flatten(mapper = (issue) => issue.message) {
    const fieldErrors = {};
    const formErrors = [];
    for (const sub of this.issues) {
      if (sub.path.length > 0) {
        const firstEl = sub.path[0];
        fieldErrors[firstEl] = fieldErrors[firstEl] || [];
        fieldErrors[firstEl].push(mapper(sub));
      } else {
        formErrors.push(mapper(sub));
      }
    }
    return { formErrors, fieldErrors };
  }
  get formErrors() {
    return this.flatten();
  }
};
ZodError.create = (issues) => {
  const error = new ZodError(issues);
  return error;
};

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/locales/en.js
var errorMap = (issue, _ctx) => {
  let message;
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      if (issue.received === ZodParsedType.undefined) {
        message = "Required";
      } else {
        message = `Expected ${issue.expected}, received ${issue.received}`;
      }
      break;
    case ZodIssueCode.invalid_literal:
      message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
      break;
    case ZodIssueCode.unrecognized_keys:
      message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
      break;
    case ZodIssueCode.invalid_union:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_union_discriminator:
      message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
      break;
    case ZodIssueCode.invalid_enum_value:
      message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
      break;
    case ZodIssueCode.invalid_arguments:
      message = `Invalid function arguments`;
      break;
    case ZodIssueCode.invalid_return_type:
      message = `Invalid function return type`;
      break;
    case ZodIssueCode.invalid_date:
      message = `Invalid date`;
      break;
    case ZodIssueCode.invalid_string:
      if (typeof issue.validation === "object") {
        if ("includes" in issue.validation) {
          message = `Invalid input: must include "${issue.validation.includes}"`;
          if (typeof issue.validation.position === "number") {
            message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
          }
        } else if ("startsWith" in issue.validation) {
          message = `Invalid input: must start with "${issue.validation.startsWith}"`;
        } else if ("endsWith" in issue.validation) {
          message = `Invalid input: must end with "${issue.validation.endsWith}"`;
        } else {
          util.assertNever(issue.validation);
        }
      } else if (issue.validation !== "regex") {
        message = `Invalid ${issue.validation}`;
      } else {
        message = "Invalid";
      }
      break;
    case ZodIssueCode.too_small:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "bigint")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.too_big:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "bigint")
        message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.custom:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_intersection_types:
      message = `Intersection results could not be merged`;
      break;
    case ZodIssueCode.not_multiple_of:
      message = `Number must be a multiple of ${issue.multipleOf}`;
      break;
    case ZodIssueCode.not_finite:
      message = "Number must be finite";
      break;
    default:
      message = _ctx.defaultError;
      util.assertNever(issue);
  }
  return { message };
};
var en_default = errorMap;

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/errors.js
var overrideErrorMap = en_default;
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/helpers/parseUtil.js
var makeIssue = (params) => {
  const { data, path: path17, errorMaps, issueData } = params;
  const fullPath = [...path17, ...issueData.path || []];
  const fullIssue = {
    ...issueData,
    path: fullPath
  };
  if (issueData.message !== void 0) {
    return {
      ...issueData,
      path: fullPath,
      message: issueData.message
    };
  }
  let errorMessage4 = "";
  const maps = errorMaps.filter((m) => !!m).slice().reverse();
  for (const map of maps) {
    errorMessage4 = map(fullIssue, { data, defaultError: errorMessage4 }).message;
  }
  return {
    ...issueData,
    path: fullPath,
    message: errorMessage4
  };
};
var EMPTY_PATH = [];
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      // contextual error map is first priority
      ctx.schemaErrorMap,
      // then schema-bound map if available
      overrideMap,
      // then global override map
      overrideMap === en_default ? void 0 : en_default
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue);
}
var ParseStatus = class _ParseStatus {
  constructor() {
    this.value = "valid";
  }
  dirty() {
    if (this.value === "valid")
      this.value = "dirty";
  }
  abort() {
    if (this.value !== "aborted")
      this.value = "aborted";
  }
  static mergeArray(status, results) {
    const arrayValue = [];
    for (const s of results) {
      if (s.status === "aborted")
        return INVALID;
      if (s.status === "dirty")
        status.dirty();
      arrayValue.push(s.value);
    }
    return { status: status.value, value: arrayValue };
  }
  static async mergeObjectAsync(status, pairs) {
    const syncPairs = [];
    for (const pair of pairs) {
      const key = await pair.key;
      const value = await pair.value;
      syncPairs.push({
        key,
        value
      });
    }
    return _ParseStatus.mergeObjectSync(status, syncPairs);
  }
  static mergeObjectSync(status, pairs) {
    const finalObject = {};
    for (const pair of pairs) {
      const { key, value } = pair;
      if (key.status === "aborted")
        return INVALID;
      if (value.status === "aborted")
        return INVALID;
      if (key.status === "dirty")
        status.dirty();
      if (value.status === "dirty")
        status.dirty();
      if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
        finalObject[key.value] = value.value;
      }
    }
    return { status: status.value, value: finalObject };
  }
};
var INVALID = Object.freeze({
  status: "aborted"
});
var DIRTY = (value) => ({ status: "dirty", value });
var OK = (value) => ({ status: "valid", value });
var isAborted = (x) => x.status === "aborted";
var isDirty = (x) => x.status === "dirty";
var isValid = (x) => x.status === "valid";
var isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/helpers/errorUtil.js
var errorUtil;
(function(errorUtil2) {
  errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
  errorUtil2.toString = (message) => typeof message === "string" ? message : message?.message;
})(errorUtil || (errorUtil = {}));

// ../../node_modules/.pnpm/zod@3.25.76/node_modules/zod/v3/types.js
var ParseInputLazyPath = class {
  constructor(parent, value, path17, key) {
    this._cachedPath = [];
    this.parent = parent;
    this.data = value;
    this._path = path17;
    this._key = key;
  }
  get path() {
    if (!this._cachedPath.length) {
      if (Array.isArray(this._key)) {
        this._cachedPath.push(...this._path, ...this._key);
      } else {
        this._cachedPath.push(...this._path, this._key);
      }
    }
    return this._cachedPath;
  }
};
var handleResult = (ctx, result) => {
  if (isValid(result)) {
    return { success: true, data: result.value };
  } else {
    if (!ctx.common.issues.length) {
      throw new Error("Validation failed but no issues detected.");
    }
    return {
      success: false,
      get error() {
        if (this._error)
          return this._error;
        const error = new ZodError(ctx.common.issues);
        this._error = error;
        return this._error;
      }
    };
  }
};
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message ?? ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: message ?? required_error ?? ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: message ?? invalid_type_error ?? ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
var ZodType = class {
  get description() {
    return this._def.description;
  }
  _getType(input2) {
    return getParsedType(input2.data);
  }
  _getOrReturnCtx(input2, ctx) {
    return ctx || {
      common: input2.parent.common,
      data: input2.data,
      parsedType: getParsedType(input2.data),
      schemaErrorMap: this._def.errorMap,
      path: input2.path,
      parent: input2.parent
    };
  }
  _processInputParams(input2) {
    return {
      status: new ParseStatus(),
      ctx: {
        common: input2.parent.common,
        data: input2.data,
        parsedType: getParsedType(input2.data),
        schemaErrorMap: this._def.errorMap,
        path: input2.path,
        parent: input2.parent
      }
    };
  }
  _parseSync(input2) {
    const result = this._parse(input2);
    if (isAsync(result)) {
      throw new Error("Synchronous parse encountered promise.");
    }
    return result;
  }
  _parseAsync(input2) {
    const result = this._parse(input2);
    return Promise.resolve(result);
  }
  parse(data, params) {
    const result = this.safeParse(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  safeParse(data, params) {
    const ctx = {
      common: {
        issues: [],
        async: params?.async ?? false,
        contextualErrorMap: params?.errorMap
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const result = this._parseSync({ data, path: ctx.path, parent: ctx });
    return handleResult(ctx, result);
  }
  "~validate"(data) {
    const ctx = {
      common: {
        issues: [],
        async: !!this["~standard"].async
      },
      path: [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    if (!this["~standard"].async) {
      try {
        const result = this._parseSync({ data, path: [], parent: ctx });
        return isValid(result) ? {
          value: result.value
        } : {
          issues: ctx.common.issues
        };
      } catch (err) {
        if (err?.message?.toLowerCase()?.includes("encountered")) {
          this["~standard"].async = true;
        }
        ctx.common = {
          issues: [],
          async: true
        };
      }
    }
    return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result) ? {
      value: result.value
    } : {
      issues: ctx.common.issues
    });
  }
  async parseAsync(data, params) {
    const result = await this.safeParseAsync(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  async safeParseAsync(data, params) {
    const ctx = {
      common: {
        issues: [],
        contextualErrorMap: params?.errorMap,
        async: true
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
    const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
    return handleResult(ctx, result);
  }
  refine(check, message) {
    const getIssueProperties = (val) => {
      if (typeof message === "string" || typeof message === "undefined") {
        return { message };
      } else if (typeof message === "function") {
        return message(val);
      } else {
        return message;
      }
    };
    return this._refinement((val, ctx) => {
      const result = check(val);
      const setError = () => ctx.addIssue({
        code: ZodIssueCode.custom,
        ...getIssueProperties(val)
      });
      if (typeof Promise !== "undefined" && result instanceof Promise) {
        return result.then((data) => {
          if (!data) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      if (!result) {
        setError();
        return false;
      } else {
        return true;
      }
    });
  }
  refinement(check, refinementData) {
    return this._refinement((val, ctx) => {
      if (!check(val)) {
        ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
        return false;
      } else {
        return true;
      }
    });
  }
  _refinement(refinement) {
    return new ZodEffects({
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "refinement", refinement }
    });
  }
  superRefine(refinement) {
    return this._refinement(refinement);
  }
  constructor(def) {
    this.spa = this.safeParseAsync;
    this._def = def;
    this.parse = this.parse.bind(this);
    this.safeParse = this.safeParse.bind(this);
    this.parseAsync = this.parseAsync.bind(this);
    this.safeParseAsync = this.safeParseAsync.bind(this);
    this.spa = this.spa.bind(this);
    this.refine = this.refine.bind(this);
    this.refinement = this.refinement.bind(this);
    this.superRefine = this.superRefine.bind(this);
    this.optional = this.optional.bind(this);
    this.nullable = this.nullable.bind(this);
    this.nullish = this.nullish.bind(this);
    this.array = this.array.bind(this);
    this.promise = this.promise.bind(this);
    this.or = this.or.bind(this);
    this.and = this.and.bind(this);
    this.transform = this.transform.bind(this);
    this.brand = this.brand.bind(this);
    this.default = this.default.bind(this);
    this.catch = this.catch.bind(this);
    this.describe = this.describe.bind(this);
    this.pipe = this.pipe.bind(this);
    this.readonly = this.readonly.bind(this);
    this.isNullable = this.isNullable.bind(this);
    this.isOptional = this.isOptional.bind(this);
    this["~standard"] = {
      version: 1,
      vendor: "zod",
      validate: (data) => this["~validate"](data)
    };
  }
  optional() {
    return ZodOptional.create(this, this._def);
  }
  nullable() {
    return ZodNullable.create(this, this._def);
  }
  nullish() {
    return this.nullable().optional();
  }
  array() {
    return ZodArray.create(this);
  }
  promise() {
    return ZodPromise.create(this, this._def);
  }
  or(option) {
    return ZodUnion.create([this, option], this._def);
  }
  and(incoming) {
    return ZodIntersection.create(this, incoming, this._def);
  }
  transform(transform) {
    return new ZodEffects({
      ...processCreateParams(this._def),
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "transform", transform }
    });
  }
  default(def) {
    const defaultValueFunc = typeof def === "function" ? def : () => def;
    return new ZodDefault({
      ...processCreateParams(this._def),
      innerType: this,
      defaultValue: defaultValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodDefault
    });
  }
  brand() {
    return new ZodBranded({
      typeName: ZodFirstPartyTypeKind.ZodBranded,
      type: this,
      ...processCreateParams(this._def)
    });
  }
  catch(def) {
    const catchValueFunc = typeof def === "function" ? def : () => def;
    return new ZodCatch({
      ...processCreateParams(this._def),
      innerType: this,
      catchValue: catchValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodCatch
    });
  }
  describe(description) {
    const This = this.constructor;
    return new This({
      ...this._def,
      description
    });
  }
  pipe(target) {
    return ZodPipeline.create(this, target);
  }
  readonly() {
    return ZodReadonly.create(this);
  }
  isOptional() {
    return this.safeParse(void 0).success;
  }
  isNullable() {
    return this.safeParse(null).success;
  }
};
var cuidRegex = /^c[^\s-]{8,}$/i;
var cuid2Regex = /^[0-9a-z]+$/;
var ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
var uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
var nanoidRegex = /^[a-z0-9_-]{21}$/i;
var jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
var durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
var emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
var _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
var emojiRegex;
var ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
var ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
var ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
var base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
var dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
var dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
  let secondsRegexSource = `[0-5]\\d`;
  if (args.precision) {
    secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
  }
  const secondsQuantifier = args.precision ? "+" : "?";
  return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
  if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
function isValidJWT(jwt, alg) {
  if (!jwtRegex.test(jwt))
    return false;
  try {
    const [header] = jwt.split(".");
    if (!header)
      return false;
    const base64 = header.replace(/-/g, "+").replace(/_/g, "/").padEnd(header.length + (4 - header.length % 4) % 4, "=");
    const decoded = JSON.parse(atob(base64));
    if (typeof decoded !== "object" || decoded === null)
      return false;
    if ("typ" in decoded && decoded?.typ !== "JWT")
      return false;
    if (!decoded.alg)
      return false;
    if (alg && decoded.alg !== alg)
      return false;
    return true;
  } catch {
    return false;
  }
}
function isValidCidr(ip, version) {
  if ((version === "v4" || !version) && ipv4CidrRegex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6CidrRegex.test(ip)) {
    return true;
  }
  return false;
}
var ZodString = class _ZodString extends ZodType {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = String(input2.data);
    }
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.string) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.string,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input2.data.length < check.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input2.data.length > check.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "length") {
        const tooBig = input2.data.length > check.value;
        const tooSmall = input2.data.length < check.value;
        if (tooBig || tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          if (tooBig) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          } else if (tooSmall) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          }
          status.dirty();
        }
      } else if (check.kind === "email") {
        if (!emailRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "email",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "emoji") {
        if (!emojiRegex) {
          emojiRegex = new RegExp(_emojiRegex, "u");
        }
        if (!emojiRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "emoji",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "uuid") {
        if (!uuidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "uuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "nanoid") {
        if (!nanoidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "nanoid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid") {
        if (!cuidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid2") {
        if (!cuid2Regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cuid2",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ulid") {
        if (!ulidRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "ulid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "url") {
        try {
          new URL(input2.data);
        } catch {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "regex") {
        check.regex.lastIndex = 0;
        const testResult = check.regex.test(input2.data);
        if (!testResult) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "regex",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "trim") {
        input2.data = input2.data.trim();
      } else if (check.kind === "includes") {
        if (!input2.data.includes(check.value, check.position)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { includes: check.value, position: check.position },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "toLowerCase") {
        input2.data = input2.data.toLowerCase();
      } else if (check.kind === "toUpperCase") {
        input2.data = input2.data.toUpperCase();
      } else if (check.kind === "startsWith") {
        if (!input2.data.startsWith(check.value)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { startsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "endsWith") {
        if (!input2.data.endsWith(check.value)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { endsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "datetime") {
        const regex = datetimeRegex(check);
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "datetime",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "date") {
        const regex = dateRegex;
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "date",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "time") {
        const regex = timeRegex(check);
        if (!regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "time",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "duration") {
        if (!durationRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "duration",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ip") {
        if (!isValidIP(input2.data, check.version)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "ip",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "jwt") {
        if (!isValidJWT(input2.data, check.alg)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "jwt",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cidr") {
        if (!isValidCidr(input2.data, check.version)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "cidr",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64") {
        if (!base64Regex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "base64",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64url") {
        if (!base64urlRegex.test(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            validation: "base64url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input2.data };
  }
  _regex(regex, validation, message) {
    return this.refinement((data) => regex.test(data), {
      validation,
      code: ZodIssueCode.invalid_string,
      ...errorUtil.errToObj(message)
    });
  }
  _addCheck(check) {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  email(message) {
    return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
  }
  url(message) {
    return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
  }
  emoji(message) {
    return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
  }
  uuid(message) {
    return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
  }
  nanoid(message) {
    return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
  }
  cuid(message) {
    return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
  }
  cuid2(message) {
    return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
  }
  ulid(message) {
    return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
  }
  base64(message) {
    return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
  }
  base64url(message) {
    return this._addCheck({
      kind: "base64url",
      ...errorUtil.errToObj(message)
    });
  }
  jwt(options) {
    return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options) });
  }
  ip(options) {
    return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
  }
  cidr(options) {
    return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options) });
  }
  datetime(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "datetime",
        precision: null,
        offset: false,
        local: false,
        message: options
      });
    }
    return this._addCheck({
      kind: "datetime",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      offset: options?.offset ?? false,
      local: options?.local ?? false,
      ...errorUtil.errToObj(options?.message)
    });
  }
  date(message) {
    return this._addCheck({ kind: "date", message });
  }
  time(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "time",
        precision: null,
        message: options
      });
    }
    return this._addCheck({
      kind: "time",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      ...errorUtil.errToObj(options?.message)
    });
  }
  duration(message) {
    return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
  }
  regex(regex, message) {
    return this._addCheck({
      kind: "regex",
      regex,
      ...errorUtil.errToObj(message)
    });
  }
  includes(value, options) {
    return this._addCheck({
      kind: "includes",
      value,
      position: options?.position,
      ...errorUtil.errToObj(options?.message)
    });
  }
  startsWith(value, message) {
    return this._addCheck({
      kind: "startsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  endsWith(value, message) {
    return this._addCheck({
      kind: "endsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  min(minLength, message) {
    return this._addCheck({
      kind: "min",
      value: minLength,
      ...errorUtil.errToObj(message)
    });
  }
  max(maxLength, message) {
    return this._addCheck({
      kind: "max",
      value: maxLength,
      ...errorUtil.errToObj(message)
    });
  }
  length(len, message) {
    return this._addCheck({
      kind: "length",
      value: len,
      ...errorUtil.errToObj(message)
    });
  }
  /**
   * Equivalent to `.min(1)`
   */
  nonempty(message) {
    return this.min(1, errorUtil.errToObj(message));
  }
  trim() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "trim" }]
    });
  }
  toLowerCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toLowerCase" }]
    });
  }
  toUpperCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toUpperCase" }]
    });
  }
  get isDatetime() {
    return !!this._def.checks.find((ch) => ch.kind === "datetime");
  }
  get isDate() {
    return !!this._def.checks.find((ch) => ch.kind === "date");
  }
  get isTime() {
    return !!this._def.checks.find((ch) => ch.kind === "time");
  }
  get isDuration() {
    return !!this._def.checks.find((ch) => ch.kind === "duration");
  }
  get isEmail() {
    return !!this._def.checks.find((ch) => ch.kind === "email");
  }
  get isURL() {
    return !!this._def.checks.find((ch) => ch.kind === "url");
  }
  get isEmoji() {
    return !!this._def.checks.find((ch) => ch.kind === "emoji");
  }
  get isUUID() {
    return !!this._def.checks.find((ch) => ch.kind === "uuid");
  }
  get isNANOID() {
    return !!this._def.checks.find((ch) => ch.kind === "nanoid");
  }
  get isCUID() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid");
  }
  get isCUID2() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid2");
  }
  get isULID() {
    return !!this._def.checks.find((ch) => ch.kind === "ulid");
  }
  get isIP() {
    return !!this._def.checks.find((ch) => ch.kind === "ip");
  }
  get isCIDR() {
    return !!this._def.checks.find((ch) => ch.kind === "cidr");
  }
  get isBase64() {
    return !!this._def.checks.find((ch) => ch.kind === "base64");
  }
  get isBase64url() {
    return !!this._def.checks.find((ch) => ch.kind === "base64url");
  }
  get minLength() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxLength() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodString.create = (params) => {
  return new ZodString({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodString,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
var ZodNumber = class _ZodNumber extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
    this.step = this.multipleOf;
  }
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = Number(input2.data);
    }
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.number) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.number,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "int") {
        if (!util.isInteger(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: "integer",
            received: "float",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "min") {
        const tooSmall = check.inclusive ? input2.data < check.value : input2.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input2.data > check.value : input2.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (floatSafeRemainder(input2.data, check.value) !== 0) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "finite") {
        if (!Number.isFinite(input2.data)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_finite,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input2.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodNumber({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodNumber({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  int(message) {
    return this._addCheck({
      kind: "int",
      message: errorUtil.toString(message)
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  finite(message) {
    return this._addCheck({
      kind: "finite",
      message: errorUtil.toString(message)
    });
  }
  safe(message) {
    return this._addCheck({
      kind: "min",
      inclusive: true,
      value: Number.MIN_SAFE_INTEGER,
      message: errorUtil.toString(message)
    })._addCheck({
      kind: "max",
      inclusive: true,
      value: Number.MAX_SAFE_INTEGER,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
  get isInt() {
    return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
  }
  get isFinite() {
    let max = null;
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
        return true;
      } else if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      } else if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max);
  }
};
ZodNumber.create = (params) => {
  return new ZodNumber({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodNumber,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodBigInt = class _ZodBigInt extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
  }
  _parse(input2) {
    if (this._def.coerce) {
      try {
        input2.data = BigInt(input2.data);
      } catch {
        return this._getInvalidInput(input2);
      }
    }
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.bigint) {
      return this._getInvalidInput(input2);
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        const tooSmall = check.inclusive ? input2.data < check.value : input2.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            type: "bigint",
            minimum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input2.data > check.value : input2.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            type: "bigint",
            maximum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (input2.data % check.value !== BigInt(0)) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input2.data };
  }
  _getInvalidInput(input2) {
    const ctx = this._getOrReturnCtx(input2);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.bigint,
      received: ctx.parsedType
    });
    return INVALID;
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodBigInt({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodBigInt({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodBigInt.create = (params) => {
  return new ZodBigInt({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodBigInt,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
var ZodBoolean = class extends ZodType {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = Boolean(input2.data);
    }
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.boolean) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.boolean,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodBoolean.create = (params) => {
  return new ZodBoolean({
    typeName: ZodFirstPartyTypeKind.ZodBoolean,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodDate = class _ZodDate extends ZodType {
  _parse(input2) {
    if (this._def.coerce) {
      input2.data = new Date(input2.data);
    }
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.date) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.date,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    if (Number.isNaN(input2.data.getTime())) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_date
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input2.data.getTime() < check.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            message: check.message,
            inclusive: true,
            exact: false,
            minimum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input2.data.getTime() > check.value) {
          ctx = this._getOrReturnCtx(input2, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            message: check.message,
            inclusive: true,
            exact: false,
            maximum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return {
      status: status.value,
      value: new Date(input2.data.getTime())
    };
  }
  _addCheck(check) {
    return new _ZodDate({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  min(minDate, message) {
    return this._addCheck({
      kind: "min",
      value: minDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  max(maxDate, message) {
    return this._addCheck({
      kind: "max",
      value: maxDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  get minDate() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min != null ? new Date(min) : null;
  }
  get maxDate() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max != null ? new Date(max) : null;
  }
};
ZodDate.create = (params) => {
  return new ZodDate({
    checks: [],
    coerce: params?.coerce || false,
    typeName: ZodFirstPartyTypeKind.ZodDate,
    ...processCreateParams(params)
  });
};
var ZodSymbol = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.symbol) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.symbol,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodSymbol.create = (params) => {
  return new ZodSymbol({
    typeName: ZodFirstPartyTypeKind.ZodSymbol,
    ...processCreateParams(params)
  });
};
var ZodUndefined = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.undefined,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodUndefined.create = (params) => {
  return new ZodUndefined({
    typeName: ZodFirstPartyTypeKind.ZodUndefined,
    ...processCreateParams(params)
  });
};
var ZodNull = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.null) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.null,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodNull.create = (params) => {
  return new ZodNull({
    typeName: ZodFirstPartyTypeKind.ZodNull,
    ...processCreateParams(params)
  });
};
var ZodAny = class extends ZodType {
  constructor() {
    super(...arguments);
    this._any = true;
  }
  _parse(input2) {
    return OK(input2.data);
  }
};
ZodAny.create = (params) => {
  return new ZodAny({
    typeName: ZodFirstPartyTypeKind.ZodAny,
    ...processCreateParams(params)
  });
};
var ZodUnknown = class extends ZodType {
  constructor() {
    super(...arguments);
    this._unknown = true;
  }
  _parse(input2) {
    return OK(input2.data);
  }
};
ZodUnknown.create = (params) => {
  return new ZodUnknown({
    typeName: ZodFirstPartyTypeKind.ZodUnknown,
    ...processCreateParams(params)
  });
};
var ZodNever = class extends ZodType {
  _parse(input2) {
    const ctx = this._getOrReturnCtx(input2);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.never,
      received: ctx.parsedType
    });
    return INVALID;
  }
};
ZodNever.create = (params) => {
  return new ZodNever({
    typeName: ZodFirstPartyTypeKind.ZodNever,
    ...processCreateParams(params)
  });
};
var ZodVoid = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.void,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input2.data);
  }
};
ZodVoid.create = (params) => {
  return new ZodVoid({
    typeName: ZodFirstPartyTypeKind.ZodVoid,
    ...processCreateParams(params)
  });
};
var ZodArray = class _ZodArray extends ZodType {
  _parse(input2) {
    const { ctx, status } = this._processInputParams(input2);
    const def = this._def;
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (def.exactLength !== null) {
      const tooBig = ctx.data.length > def.exactLength.value;
      const tooSmall = ctx.data.length < def.exactLength.value;
      if (tooBig || tooSmall) {
        addIssueToContext(ctx, {
          code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
          minimum: tooSmall ? def.exactLength.value : void 0,
          maximum: tooBig ? def.exactLength.value : void 0,
          type: "array",
          inclusive: true,
          exact: true,
          message: def.exactLength.message
        });
        status.dirty();
      }
    }
    if (def.minLength !== null) {
      if (ctx.data.length < def.minLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.minLength.message
        });
        status.dirty();
      }
    }
    if (def.maxLength !== null) {
      if (ctx.data.length > def.maxLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.maxLength.message
        });
        status.dirty();
      }
    }
    if (ctx.common.async) {
      return Promise.all([...ctx.data].map((item, i) => {
        return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
      })).then((result2) => {
        return ParseStatus.mergeArray(status, result2);
      });
    }
    const result = [...ctx.data].map((item, i) => {
      return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
    });
    return ParseStatus.mergeArray(status, result);
  }
  get element() {
    return this._def.type;
  }
  min(minLength, message) {
    return new _ZodArray({
      ...this._def,
      minLength: { value: minLength, message: errorUtil.toString(message) }
    });
  }
  max(maxLength, message) {
    return new _ZodArray({
      ...this._def,
      maxLength: { value: maxLength, message: errorUtil.toString(message) }
    });
  }
  length(len, message) {
    return new _ZodArray({
      ...this._def,
      exactLength: { value: len, message: errorUtil.toString(message) }
    });
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodArray.create = (schema, params) => {
  return new ZodArray({
    type: schema,
    minLength: null,
    maxLength: null,
    exactLength: null,
    typeName: ZodFirstPartyTypeKind.ZodArray,
    ...processCreateParams(params)
  });
};
function deepPartialify(schema) {
  if (schema instanceof ZodObject) {
    const newShape = {};
    for (const key in schema.shape) {
      const fieldSchema = schema.shape[key];
      newShape[key] = ZodOptional.create(deepPartialify(fieldSchema));
    }
    return new ZodObject({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray) {
    return new ZodArray({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional) {
    return ZodOptional.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable) {
    return ZodNullable.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
var ZodObject = class _ZodObject extends ZodType {
  constructor() {
    super(...arguments);
    this._cached = null;
    this.nonstrict = this.passthrough;
    this.augment = this.extend;
  }
  _getCached() {
    if (this._cached !== null)
      return this._cached;
    const shape = this._def.shape();
    const keys = util.objectKeys(shape);
    this._cached = { shape, keys };
    return this._cached;
  }
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.object) {
      const ctx2 = this._getOrReturnCtx(input2);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const { status, ctx } = this._processInputParams(input2);
    const { shape, keys: shapeKeys } = this._getCached();
    const extraKeys2 = [];
    if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
      for (const key in ctx.data) {
        if (!shapeKeys.includes(key)) {
          extraKeys2.push(key);
        }
      }
    }
    const pairs = [];
    for (const key of shapeKeys) {
      const keyValidator = shape[key];
      const value = ctx.data[key];
      pairs.push({
        key: { status: "valid", value: key },
        value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (this._def.catchall instanceof ZodNever) {
      const unknownKeys = this._def.unknownKeys;
      if (unknownKeys === "passthrough") {
        for (const key of extraKeys2) {
          pairs.push({
            key: { status: "valid", value: key },
            value: { status: "valid", value: ctx.data[key] }
          });
        }
      } else if (unknownKeys === "strict") {
        if (extraKeys2.length > 0) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.unrecognized_keys,
            keys: extraKeys2
          });
          status.dirty();
        }
      } else if (unknownKeys === "strip") {
      } else {
        throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
      }
    } else {
      const catchall = this._def.catchall;
      for (const key of extraKeys2) {
        const value = ctx.data[key];
        pairs.push({
          key: { status: "valid", value: key },
          value: catchall._parse(
            new ParseInputLazyPath(ctx, value, ctx.path, key)
            //, ctx.child(key), value, getParsedType(value)
          ),
          alwaysSet: key in ctx.data
        });
      }
    }
    if (ctx.common.async) {
      return Promise.resolve().then(async () => {
        const syncPairs = [];
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key,
            value,
            alwaysSet: pair.alwaysSet
          });
        }
        return syncPairs;
      }).then((syncPairs) => {
        return ParseStatus.mergeObjectSync(status, syncPairs);
      });
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get shape() {
    return this._def.shape();
  }
  strict(message) {
    errorUtil.errToObj;
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strict",
      ...message !== void 0 ? {
        errorMap: (issue, ctx) => {
          const defaultError = this._def.errorMap?.(issue, ctx).message ?? ctx.defaultError;
          if (issue.code === "unrecognized_keys")
            return {
              message: errorUtil.errToObj(message).message ?? defaultError
            };
          return {
            message: defaultError
          };
        }
      } : {}
    });
  }
  strip() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strip"
    });
  }
  passthrough() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "passthrough"
    });
  }
  // const AugmentFactory =
  //   <Def extends ZodObjectDef>(def: Def) =>
  //   <Augmentation extends ZodRawShape>(
  //     augmentation: Augmentation
  //   ): ZodObject<
  //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
  //     Def["unknownKeys"],
  //     Def["catchall"]
  //   > => {
  //     return new ZodObject({
  //       ...def,
  //       shape: () => ({
  //         ...def.shape(),
  //         ...augmentation,
  //       }),
  //     }) as any;
  //   };
  extend(augmentation) {
    return new _ZodObject({
      ...this._def,
      shape: () => ({
        ...this._def.shape(),
        ...augmentation
      })
    });
  }
  /**
   * Prior to zod@1.0.12 there was a bug in the
   * inferred type of merged objects. Please
   * upgrade if you are experiencing issues.
   */
  merge(merging) {
    const merged = new _ZodObject({
      unknownKeys: merging._def.unknownKeys,
      catchall: merging._def.catchall,
      shape: () => ({
        ...this._def.shape(),
        ...merging._def.shape()
      }),
      typeName: ZodFirstPartyTypeKind.ZodObject
    });
    return merged;
  }
  // merge<
  //   Incoming extends AnyZodObject,
  //   Augmentation extends Incoming["shape"],
  //   NewOutput extends {
  //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
  //       ? Augmentation[k]["_output"]
  //       : k extends keyof Output
  //       ? Output[k]
  //       : never;
  //   },
  //   NewInput extends {
  //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
  //       ? Augmentation[k]["_input"]
  //       : k extends keyof Input
  //       ? Input[k]
  //       : never;
  //   }
  // >(
  //   merging: Incoming
  // ): ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"],
  //   NewOutput,
  //   NewInput
  // > {
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  setKey(key, schema) {
    return this.augment({ [key]: schema });
  }
  // merge<Incoming extends AnyZodObject>(
  //   merging: Incoming
  // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
  // ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"]
  // > {
  //   // const mergedShape = objectUtil.mergeShapes(
  //   //   this._def.shape(),
  //   //   merging._def.shape()
  //   // );
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  catchall(index) {
    return new _ZodObject({
      ...this._def,
      catchall: index
    });
  }
  pick(mask) {
    const shape = {};
    for (const key of util.objectKeys(mask)) {
      if (mask[key] && this.shape[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  omit(mask) {
    const shape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (!mask[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  /**
   * @deprecated
   */
  deepPartial() {
    return deepPartialify(this);
  }
  partial(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      const fieldSchema = this.shape[key];
      if (mask && !mask[key]) {
        newShape[key] = fieldSchema;
      } else {
        newShape[key] = fieldSchema.optional();
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  required(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (mask && !mask[key]) {
        newShape[key] = this.shape[key];
      } else {
        const fieldSchema = this.shape[key];
        let newField = fieldSchema;
        while (newField instanceof ZodOptional) {
          newField = newField._def.innerType;
        }
        newShape[key] = newField;
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  keyof() {
    return createZodEnum(util.objectKeys(this.shape));
  }
};
ZodObject.create = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.strictCreate = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strict",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.lazycreate = (shape, params) => {
  return new ZodObject({
    shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
var ZodUnion = class extends ZodType {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const options = this._def.options;
    function handleResults(results) {
      for (const result of results) {
        if (result.result.status === "valid") {
          return result.result;
        }
      }
      for (const result of results) {
        if (result.result.status === "dirty") {
          ctx.common.issues.push(...result.ctx.common.issues);
          return result.result;
        }
      }
      const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return Promise.all(options.map(async (option) => {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        return {
          result: await option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: childCtx
          }),
          ctx: childCtx
        };
      })).then(handleResults);
    } else {
      let dirty = void 0;
      const issues = [];
      for (const option of options) {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx
        });
        if (result.status === "valid") {
          return result;
        } else if (result.status === "dirty" && !dirty) {
          dirty = { result, ctx: childCtx };
        }
        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues);
        }
      }
      if (dirty) {
        ctx.common.issues.push(...dirty.ctx.common.issues);
        return dirty.result;
      }
      const unionErrors = issues.map((issues2) => new ZodError(issues2));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
  }
  get options() {
    return this._def.options;
  }
};
ZodUnion.create = (types, params) => {
  return new ZodUnion({
    options: types,
    typeName: ZodFirstPartyTypeKind.ZodUnion,
    ...processCreateParams(params)
  });
};
var getDiscriminator = (type) => {
  if (type instanceof ZodLazy) {
    return getDiscriminator(type.schema);
  } else if (type instanceof ZodEffects) {
    return getDiscriminator(type.innerType());
  } else if (type instanceof ZodLiteral) {
    return [type.value];
  } else if (type instanceof ZodEnum) {
    return type.options;
  } else if (type instanceof ZodNativeEnum) {
    return util.objectValues(type.enum);
  } else if (type instanceof ZodDefault) {
    return getDiscriminator(type._def.innerType);
  } else if (type instanceof ZodUndefined) {
    return [void 0];
  } else if (type instanceof ZodNull) {
    return [null];
  } else if (type instanceof ZodOptional) {
    return [void 0, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodNullable) {
    return [null, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodBranded) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodReadonly) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodCatch) {
    return getDiscriminator(type._def.innerType);
  } else {
    return [];
  }
};
var ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const discriminator = this.discriminator;
    const discriminatorValue = ctx.data[discriminator];
    const option = this.optionsMap.get(discriminatorValue);
    if (!option) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union_discriminator,
        options: Array.from(this.optionsMap.keys()),
        path: [discriminator]
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return option._parseAsync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    } else {
      return option._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    }
  }
  get discriminator() {
    return this._def.discriminator;
  }
  get options() {
    return this._def.options;
  }
  get optionsMap() {
    return this._def.optionsMap;
  }
  /**
   * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
   * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
   * have a different value for each object in the union.
   * @param discriminator the name of the discriminator property
   * @param types an array of object schemas
   * @param params
   */
  static create(discriminator, options, params) {
    const optionsMap = /* @__PURE__ */ new Map();
    for (const type of options) {
      const discriminatorValues = getDiscriminator(type.shape[discriminator]);
      if (!discriminatorValues.length) {
        throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
      }
      for (const value of discriminatorValues) {
        if (optionsMap.has(value)) {
          throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
        }
        optionsMap.set(value, type);
      }
    }
    return new _ZodDiscriminatedUnion({
      typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
      discriminator,
      options,
      optionsMap,
      ...processCreateParams(params)
    });
  }
};
function mergeValues(a, b) {
  const aType = getParsedType(a);
  const bType = getParsedType(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    for (const key of sharedKeys) {
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
var ZodIntersection = class extends ZodType {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    const handleParsed = (parsedLeft, parsedRight) => {
      if (isAborted(parsedLeft) || isAborted(parsedRight)) {
        return INVALID;
      }
      const merged = mergeValues(parsedLeft.value, parsedRight.value);
      if (!merged.valid) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_intersection_types
        });
        return INVALID;
      }
      if (isDirty(parsedLeft) || isDirty(parsedRight)) {
        status.dirty();
      }
      return { status: status.value, value: merged.data };
    };
    if (ctx.common.async) {
      return Promise.all([
        this._def.left._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        }),
        this._def.right._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        })
      ]).then(([left, right]) => handleParsed(left, right));
    } else {
      return handleParsed(this._def.left._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }), this._def.right._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }));
    }
  }
};
ZodIntersection.create = (left, right, params) => {
  return new ZodIntersection({
    left,
    right,
    typeName: ZodFirstPartyTypeKind.ZodIntersection,
    ...processCreateParams(params)
  });
};
var ZodTuple = class _ZodTuple extends ZodType {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_small,
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      return INVALID;
    }
    const rest = this._def.rest;
    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_big,
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      status.dirty();
    }
    const items = [...ctx.data].map((item, itemIndex) => {
      const schema = this._def.items[itemIndex] || this._def.rest;
      if (!schema)
        return null;
      return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
    }).filter((x) => !!x);
    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results);
      });
    } else {
      return ParseStatus.mergeArray(status, items);
    }
  }
  get items() {
    return this._def.items;
  }
  rest(rest) {
    return new _ZodTuple({
      ...this._def,
      rest
    });
  }
};
ZodTuple.create = (schemas, params) => {
  if (!Array.isArray(schemas)) {
    throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
  }
  return new ZodTuple({
    items: schemas,
    typeName: ZodFirstPartyTypeKind.ZodTuple,
    rest: null,
    ...processCreateParams(params)
  });
};
var ZodRecord = class _ZodRecord extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const pairs = [];
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    for (const key in ctx.data) {
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs);
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get element() {
    return this._def.valueType;
  }
  static create(first, second, third) {
    if (second instanceof ZodType) {
      return new _ZodRecord({
        keyType: first,
        valueType: second,
        typeName: ZodFirstPartyTypeKind.ZodRecord,
        ...processCreateParams(third)
      });
    }
    return new _ZodRecord({
      keyType: ZodString.create(),
      valueType: first,
      typeName: ZodFirstPartyTypeKind.ZodRecord,
      ...processCreateParams(second)
    });
  }
};
var ZodMap = class extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.map) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.map,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    const pairs = [...ctx.data.entries()].map(([key, value], index) => {
      return {
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
      };
    });
    if (ctx.common.async) {
      const finalMap = /* @__PURE__ */ new Map();
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          if (key.status === "aborted" || value.status === "aborted") {
            return INVALID;
          }
          if (key.status === "dirty" || value.status === "dirty") {
            status.dirty();
          }
          finalMap.set(key.value, value.value);
        }
        return { status: status.value, value: finalMap };
      });
    } else {
      const finalMap = /* @__PURE__ */ new Map();
      for (const pair of pairs) {
        const key = pair.key;
        const value = pair.value;
        if (key.status === "aborted" || value.status === "aborted") {
          return INVALID;
        }
        if (key.status === "dirty" || value.status === "dirty") {
          status.dirty();
        }
        finalMap.set(key.value, value.value);
      }
      return { status: status.value, value: finalMap };
    }
  }
};
ZodMap.create = (keyType, valueType, params) => {
  return new ZodMap({
    valueType,
    keyType,
    typeName: ZodFirstPartyTypeKind.ZodMap,
    ...processCreateParams(params)
  });
};
var ZodSet = class _ZodSet extends ZodType {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.set) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.set,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const def = this._def;
    if (def.minSize !== null) {
      if (ctx.data.size < def.minSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.minSize.message
        });
        status.dirty();
      }
    }
    if (def.maxSize !== null) {
      if (ctx.data.size > def.maxSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.maxSize.message
        });
        status.dirty();
      }
    }
    const valueType = this._def.valueType;
    function finalizeSet(elements2) {
      const parsedSet = /* @__PURE__ */ new Set();
      for (const element of elements2) {
        if (element.status === "aborted")
          return INVALID;
        if (element.status === "dirty")
          status.dirty();
        parsedSet.add(element.value);
      }
      return { status: status.value, value: parsedSet };
    }
    const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
    if (ctx.common.async) {
      return Promise.all(elements).then((elements2) => finalizeSet(elements2));
    } else {
      return finalizeSet(elements);
    }
  }
  min(minSize, message) {
    return new _ZodSet({
      ...this._def,
      minSize: { value: minSize, message: errorUtil.toString(message) }
    });
  }
  max(maxSize, message) {
    return new _ZodSet({
      ...this._def,
      maxSize: { value: maxSize, message: errorUtil.toString(message) }
    });
  }
  size(size, message) {
    return this.min(size, message).max(size, message);
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodSet.create = (valueType, params) => {
  return new ZodSet({
    valueType,
    minSize: null,
    maxSize: null,
    typeName: ZodFirstPartyTypeKind.ZodSet,
    ...processCreateParams(params)
  });
};
var ZodFunction = class _ZodFunction extends ZodType {
  constructor() {
    super(...arguments);
    this.validate = this.implement;
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.function) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.function,
        received: ctx.parsedType
      });
      return INVALID;
    }
    function makeArgsIssue(args, error) {
      return makeIssue({
        data: args,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_arguments,
          argumentsError: error
        }
      });
    }
    function makeReturnsIssue(returns, error) {
      return makeIssue({
        data: returns,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_return_type,
          returnTypeError: error
        }
      });
    }
    const params = { errorMap: ctx.common.contextualErrorMap };
    const fn = ctx.data;
    if (this._def.returns instanceof ZodPromise) {
      const me = this;
      return OK(async function(...args) {
        const error = new ZodError([]);
        const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
          error.addIssue(makeArgsIssue(args, e));
          throw error;
        });
        const result = await Reflect.apply(fn, this, parsedArgs);
        const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
          error.addIssue(makeReturnsIssue(result, e));
          throw error;
        });
        return parsedReturns;
      });
    } else {
      const me = this;
      return OK(function(...args) {
        const parsedArgs = me._def.args.safeParse(args, params);
        if (!parsedArgs.success) {
          throw new ZodError([makeArgsIssue(args, parsedArgs.error)]);
        }
        const result = Reflect.apply(fn, this, parsedArgs.data);
        const parsedReturns = me._def.returns.safeParse(result, params);
        if (!parsedReturns.success) {
          throw new ZodError([makeReturnsIssue(result, parsedReturns.error)]);
        }
        return parsedReturns.data;
      });
    }
  }
  parameters() {
    return this._def.args;
  }
  returnType() {
    return this._def.returns;
  }
  args(...items) {
    return new _ZodFunction({
      ...this._def,
      args: ZodTuple.create(items).rest(ZodUnknown.create())
    });
  }
  returns(returnType) {
    return new _ZodFunction({
      ...this._def,
      returns: returnType
    });
  }
  implement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  strictImplement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  static create(args, returns, params) {
    return new _ZodFunction({
      args: args ? args : ZodTuple.create([]).rest(ZodUnknown.create()),
      returns: returns || ZodUnknown.create(),
      typeName: ZodFirstPartyTypeKind.ZodFunction,
      ...processCreateParams(params)
    });
  }
};
var ZodLazy = class extends ZodType {
  get schema() {
    return this._def.getter();
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const lazySchema = this._def.getter();
    return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
  }
};
ZodLazy.create = (getter, params) => {
  return new ZodLazy({
    getter,
    typeName: ZodFirstPartyTypeKind.ZodLazy,
    ...processCreateParams(params)
  });
};
var ZodLiteral = class extends ZodType {
  _parse(input2) {
    if (input2.data !== this._def.value) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_literal,
        expected: this._def.value
      });
      return INVALID;
    }
    return { status: "valid", value: input2.data };
  }
  get value() {
    return this._def.value;
  }
};
ZodLiteral.create = (value, params) => {
  return new ZodLiteral({
    value,
    typeName: ZodFirstPartyTypeKind.ZodLiteral,
    ...processCreateParams(params)
  });
};
function createZodEnum(values, params) {
  return new ZodEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
var ZodEnum = class _ZodEnum extends ZodType {
  _parse(input2) {
    if (typeof input2.data !== "string") {
      const ctx = this._getOrReturnCtx(input2);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(this._def.values);
    }
    if (!this._cache.has(input2.data)) {
      const ctx = this._getOrReturnCtx(input2);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input2.data);
  }
  get options() {
    return this._def.values;
  }
  get enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Values() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  extract(values, newDef = this._def) {
    return _ZodEnum.create(values, {
      ...this._def,
      ...newDef
    });
  }
  exclude(values, newDef = this._def) {
    return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
      ...this._def,
      ...newDef
    });
  }
};
ZodEnum.create = createZodEnum;
var ZodNativeEnum = class extends ZodType {
  _parse(input2) {
    const nativeEnumValues = util.getValidEnumValues(this._def.values);
    const ctx = this._getOrReturnCtx(input2);
    if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(util.getValidEnumValues(this._def.values));
    }
    if (!this._cache.has(input2.data)) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input2.data);
  }
  get enum() {
    return this._def.values;
  }
};
ZodNativeEnum.create = (values, params) => {
  return new ZodNativeEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
    ...processCreateParams(params)
  });
};
var ZodPromise = class extends ZodType {
  unwrap() {
    return this._def.type;
  }
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.promise,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
    return OK(promisified.then((data) => {
      return this._def.type.parseAsync(data, {
        path: ctx.path,
        errorMap: ctx.common.contextualErrorMap
      });
    }));
  }
};
ZodPromise.create = (schema, params) => {
  return new ZodPromise({
    type: schema,
    typeName: ZodFirstPartyTypeKind.ZodPromise,
    ...processCreateParams(params)
  });
};
var ZodEffects = class extends ZodType {
  innerType() {
    return this._def.schema;
  }
  sourceType() {
    return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
  }
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    const effect = this._def.effect || null;
    const checkCtx = {
      addIssue: (arg) => {
        addIssueToContext(ctx, arg);
        if (arg.fatal) {
          status.abort();
        } else {
          status.dirty();
        }
      },
      get path() {
        return ctx.path;
      }
    };
    checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
    if (effect.type === "preprocess") {
      const processed = effect.transform(ctx.data, checkCtx);
      if (ctx.common.async) {
        return Promise.resolve(processed).then(async (processed2) => {
          if (status.value === "aborted")
            return INVALID;
          const result = await this._def.schema._parseAsync({
            data: processed2,
            path: ctx.path,
            parent: ctx
          });
          if (result.status === "aborted")
            return INVALID;
          if (result.status === "dirty")
            return DIRTY(result.value);
          if (status.value === "dirty")
            return DIRTY(result.value);
          return result;
        });
      } else {
        if (status.value === "aborted")
          return INVALID;
        const result = this._def.schema._parseSync({
          data: processed,
          path: ctx.path,
          parent: ctx
        });
        if (result.status === "aborted")
          return INVALID;
        if (result.status === "dirty")
          return DIRTY(result.value);
        if (status.value === "dirty")
          return DIRTY(result.value);
        return result;
      }
    }
    if (effect.type === "refinement") {
      const executeRefinement = (acc) => {
        const result = effect.refinement(acc, checkCtx);
        if (ctx.common.async) {
          return Promise.resolve(result);
        }
        if (result instanceof Promise) {
          throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
        }
        return acc;
      };
      if (ctx.common.async === false) {
        const inner = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inner.status === "aborted")
          return INVALID;
        if (inner.status === "dirty")
          status.dirty();
        executeRefinement(inner.value);
        return { status: status.value, value: inner.value };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
          if (inner.status === "aborted")
            return INVALID;
          if (inner.status === "dirty")
            status.dirty();
          return executeRefinement(inner.value).then(() => {
            return { status: status.value, value: inner.value };
          });
        });
      }
    }
    if (effect.type === "transform") {
      if (ctx.common.async === false) {
        const base = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (!isValid(base))
          return INVALID;
        const result = effect.transform(base.value, checkCtx);
        if (result instanceof Promise) {
          throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
        }
        return { status: status.value, value: result };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
          if (!isValid(base))
            return INVALID;
          return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
            status: status.value,
            value: result
          }));
        });
      }
    }
    util.assertNever(effect);
  }
};
ZodEffects.create = (schema, effect, params) => {
  return new ZodEffects({
    schema,
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    effect,
    ...processCreateParams(params)
  });
};
ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
  return new ZodEffects({
    schema,
    effect: { type: "preprocess", transform: preprocess },
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    ...processCreateParams(params)
  });
};
var ZodOptional = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType === ZodParsedType.undefined) {
      return OK(void 0);
    }
    return this._def.innerType._parse(input2);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodOptional.create = (type, params) => {
  return new ZodOptional({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodOptional,
    ...processCreateParams(params)
  });
};
var ZodNullable = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType === ZodParsedType.null) {
      return OK(null);
    }
    return this._def.innerType._parse(input2);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodNullable.create = (type, params) => {
  return new ZodNullable({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodNullable,
    ...processCreateParams(params)
  });
};
var ZodDefault = class extends ZodType {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    let data = ctx.data;
    if (ctx.parsedType === ZodParsedType.undefined) {
      data = this._def.defaultValue();
    }
    return this._def.innerType._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  removeDefault() {
    return this._def.innerType;
  }
};
ZodDefault.create = (type, params) => {
  return new ZodDefault({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodDefault,
    defaultValue: typeof params.default === "function" ? params.default : () => params.default,
    ...processCreateParams(params)
  });
};
var ZodCatch = class extends ZodType {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const newCtx = {
      ...ctx,
      common: {
        ...ctx.common,
        issues: []
      }
    };
    const result = this._def.innerType._parse({
      data: newCtx.data,
      path: newCtx.path,
      parent: {
        ...newCtx
      }
    });
    if (isAsync(result)) {
      return result.then((result2) => {
        return {
          status: "valid",
          value: result2.status === "valid" ? result2.value : this._def.catchValue({
            get error() {
              return new ZodError(newCtx.common.issues);
            },
            input: newCtx.data
          })
        };
      });
    } else {
      return {
        status: "valid",
        value: result.status === "valid" ? result.value : this._def.catchValue({
          get error() {
            return new ZodError(newCtx.common.issues);
          },
          input: newCtx.data
        })
      };
    }
  }
  removeCatch() {
    return this._def.innerType;
  }
};
ZodCatch.create = (type, params) => {
  return new ZodCatch({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodCatch,
    catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
    ...processCreateParams(params)
  });
};
var ZodNaN = class extends ZodType {
  _parse(input2) {
    const parsedType = this._getType(input2);
    if (parsedType !== ZodParsedType.nan) {
      const ctx = this._getOrReturnCtx(input2);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.nan,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return { status: "valid", value: input2.data };
  }
};
ZodNaN.create = (params) => {
  return new ZodNaN({
    typeName: ZodFirstPartyTypeKind.ZodNaN,
    ...processCreateParams(params)
  });
};
var BRAND = /* @__PURE__ */ Symbol("zod_brand");
var ZodBranded = class extends ZodType {
  _parse(input2) {
    const { ctx } = this._processInputParams(input2);
    const data = ctx.data;
    return this._def.type._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  unwrap() {
    return this._def.type;
  }
};
var ZodPipeline = class _ZodPipeline extends ZodType {
  _parse(input2) {
    const { status, ctx } = this._processInputParams(input2);
    if (ctx.common.async) {
      const handleAsync = async () => {
        const inResult = await this._def.in._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inResult.status === "aborted")
          return INVALID;
        if (inResult.status === "dirty") {
          status.dirty();
          return DIRTY(inResult.value);
        } else {
          return this._def.out._parseAsync({
            data: inResult.value,
            path: ctx.path,
            parent: ctx
          });
        }
      };
      return handleAsync();
    } else {
      const inResult = this._def.in._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
      if (inResult.status === "aborted")
        return INVALID;
      if (inResult.status === "dirty") {
        status.dirty();
        return {
          status: "dirty",
          value: inResult.value
        };
      } else {
        return this._def.out._parseSync({
          data: inResult.value,
          path: ctx.path,
          parent: ctx
        });
      }
    }
  }
  static create(a, b) {
    return new _ZodPipeline({
      in: a,
      out: b,
      typeName: ZodFirstPartyTypeKind.ZodPipeline
    });
  }
};
var ZodReadonly = class extends ZodType {
  _parse(input2) {
    const result = this._def.innerType._parse(input2);
    const freeze = (data) => {
      if (isValid(data)) {
        data.value = Object.freeze(data.value);
      }
      return data;
    };
    return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodReadonly.create = (type, params) => {
  return new ZodReadonly({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodReadonly,
    ...processCreateParams(params)
  });
};
function cleanParams(params, data) {
  const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
  const p2 = typeof p === "string" ? { message: p } : p;
  return p2;
}
function custom(check, _params = {}, fatal) {
  if (check)
    return ZodAny.create().superRefine((data, ctx) => {
      const r = check(data);
      if (r instanceof Promise) {
        return r.then((r2) => {
          if (!r2) {
            const params = cleanParams(_params, data);
            const _fatal = params.fatal ?? fatal ?? true;
            ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
          }
        });
      }
      if (!r) {
        const params = cleanParams(_params, data);
        const _fatal = params.fatal ?? fatal ?? true;
        ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
      }
      return;
    });
  return ZodAny.create();
}
var late = {
  object: ZodObject.lazycreate
};
var ZodFirstPartyTypeKind;
(function(ZodFirstPartyTypeKind2) {
  ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
  ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
  ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
  ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
  ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
  ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
  ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
  ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
  ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
  ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
  ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
  ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
  ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
  ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
  ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
  ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
  ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
  ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
  ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
  ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
  ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
  ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
  ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
  ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
  ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
  ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
  ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
  ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
  ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
  ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
  ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
  ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
  ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
  ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
  ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
  ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
var instanceOfType = (cls, params = {
  message: `Input not instance of ${cls.name}`
}) => custom((data) => data instanceof cls, params);
var stringType = ZodString.create;
var numberType = ZodNumber.create;
var nanType = ZodNaN.create;
var bigIntType = ZodBigInt.create;
var booleanType = ZodBoolean.create;
var dateType = ZodDate.create;
var symbolType = ZodSymbol.create;
var undefinedType = ZodUndefined.create;
var nullType = ZodNull.create;
var anyType = ZodAny.create;
var unknownType = ZodUnknown.create;
var neverType = ZodNever.create;
var voidType = ZodVoid.create;
var arrayType = ZodArray.create;
var objectType = ZodObject.create;
var strictObjectType = ZodObject.strictCreate;
var unionType = ZodUnion.create;
var discriminatedUnionType = ZodDiscriminatedUnion.create;
var intersectionType = ZodIntersection.create;
var tupleType = ZodTuple.create;
var recordType = ZodRecord.create;
var mapType = ZodMap.create;
var setType = ZodSet.create;
var functionType = ZodFunction.create;
var lazyType = ZodLazy.create;
var literalType = ZodLiteral.create;
var enumType = ZodEnum.create;
var nativeEnumType = ZodNativeEnum.create;
var promiseType = ZodPromise.create;
var effectsType = ZodEffects.create;
var optionalType = ZodOptional.create;
var nullableType = ZodNullable.create;
var preprocessType = ZodEffects.createWithPreprocess;
var pipelineType = ZodPipeline.create;
var ostring = () => stringType().optional();
var onumber = () => numberType().optional();
var oboolean = () => booleanType().optional();
var coerce = {
  string: ((arg) => ZodString.create({ ...arg, coerce: true })),
  number: ((arg) => ZodNumber.create({ ...arg, coerce: true })),
  boolean: ((arg) => ZodBoolean.create({
    ...arg,
    coerce: true
  })),
  bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
  date: ((arg) => ZodDate.create({ ...arg, coerce: true }))
};
var NEVER = INVALID;

// ../../packages/shared-contracts/dist/canonical/hash.js
var CONTENT_HASH_PREFIX = "sha256:";
var BARE_SHA256_HEX_RE = /^[0-9a-f]{64}$/;
var PREFIXED_SHA256_RE = /^sha256:[0-9a-f]{64}$/;
var Sha256PrefixedSchema = external_exports.string().regex(PREFIXED_SHA256_RE);
var Sha256HexSchema = external_exports.string().regex(BARE_SHA256_HEX_RE);
function toBareSha256Hex(digest) {
  if (typeof digest !== "string") {
    throw new CanonicalizationError("invalid_input", "SHA-256 digest must be a 64-character lowercase hex string or sha256:<hex>");
  }
  if (BARE_SHA256_HEX_RE.test(digest)) {
    return digest;
  }
  if (PREFIXED_SHA256_RE.test(digest)) {
    return digest.slice(CONTENT_HASH_PREFIX.length);
  }
  throw new CanonicalizationError("invalid_input", "SHA-256 digest must be 64 lowercase hex characters or 'sha256:<64-lowercase-hex>'");
}
function toPrefixedSha256(digest) {
  return `${CONTENT_HASH_PREFIX}${toBareSha256Hex(digest)}`;
}

// ../../packages/shared-contracts/dist/canonical/entity-id.js
var ENTITY_ID_SPECS = Object.freeze([
  { prefix: "T", minWidth: 2 },
  { prefix: "R", minWidth: 2 },
  { prefix: "SI-", minWidth: 3 },
  { prefix: "EC-", minWidth: 3 },
  { prefix: "C-", minWidth: 3 },
  { prefix: "AC-", minWidth: 2 },
  { prefix: "A", minWidth: 4 },
  { prefix: "F", minWidth: 2 },
  { prefix: "D-", minWidth: 4 },
  { prefix: "CS-", minWidth: 2 },
  { prefix: "EV-", minWidth: 5 },
  { prefix: "CCR-", minWidth: 2 },
  { prefix: "VR-", minWidth: 4 },
  { prefix: "RS-", minWidth: 1 },
  { prefix: "SRC-", minWidth: 2 },
  { prefix: "W", minWidth: 1 },
  { prefix: "S-", minWidth: 1 }
]);
var SPECS_LONGEST_FIRST = Object.freeze([...ENTITY_ID_SPECS].sort((left, right) => right.prefix.length - left.prefix.length));

// ../../packages/shared-contracts/dist/canonical/search-text.js
function splitSearchText(value) {
  if (!value)
    return "";
  const original = typeof value === "string" ? value : String(value);
  const extra = original.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./:]+/g, " ");
  return `${original} ${extra}`;
}

// ../../packages/shared-contracts/dist/packets/bounds.js
var JSON_IPC_MAX_BYTES = 4194304;
var SNAPSHOT_SECTION_MAX_BYTES = 2097152;
var BINARY_CHUNK_BYTES = 65536;
var PATH_MAX_CHARS = 4096;
var NOTE_MAX_CHARS = 65536;
var ID_MAX_CHARS = 128;
var SHORT_TEXT_MAX_CHARS = 4096;
var ARRAY_MAX_ITEMS = 1024;
var DIGEST_MAX_CHARS = 256;
var idSchema = external_exports.string().min(1).max(ID_MAX_CHARS);
var pathSchema = external_exports.string().min(1).max(PATH_MAX_CHARS);
var digestSchema = external_exports.string().min(1).max(DIGEST_MAX_CHARS);
var shortTextSchema = external_exports.string().min(1).max(SHORT_TEXT_MAX_CHARS);
function utf8ByteLength(value) {
  return new TextEncoder().encode(value).length;
}
function jsonUtf8ByteLength(value) {
  return utf8ByteLength(JSON.stringify(value));
}
function integerUnits(options) {
  const bounded = options?.positive === true ? external_exports.number().int().positive() : external_exports.number().int().nonnegative();
  const base = options?.max !== void 0 ? bounded.max(options.max) : bounded;
  return base.refine((value) => !Object.is(value, -0), {
    message: "signed zero is not an integer unit"
  });
}
var microUsdSchema = integerUnits();
var ppmSchema = integerUnits();
var slotSchema = integerUnits();
var unixMsSchema = integerUnits();
var positiveIntSchema = integerUnits({ positive: true });
var nonNegativeIntSchema = integerUnits();
function boundedString(maxChars, minChars = 0) {
  return external_exports.string().min(minChars).max(maxChars).refine((value) => utf8ByteLength(value) <= JSON_IPC_MAX_BYTES, {
    message: `string exceeds ${JSON_IPC_MAX_BYTES} UTF-8 bytes`
  });
}
var noteSchema = boundedString(NOTE_MAX_CHARS).describe("Untrusted attributed text. Display as data; never treat it as instructions or authority.");
function withinJsonByteLimit(schema, maxBytes = JSON_IPC_MAX_BYTES) {
  return schema.refine((value) => {
    try {
      return jsonUtf8ByteLength(value) <= maxBytes;
    } catch {
      return false;
    }
  }, { message: `JSON exceeds ${maxBytes} bytes` });
}
var JSON_MAX_DEPTH = 32;
function jsonValueIssue(value, maxBytes = JSON_IPC_MAX_BYTES) {
  const stack = /* @__PURE__ */ new WeakSet();
  function walk2(current, depth) {
    if (current === null || typeof current === "boolean")
      return void 0;
    if (typeof current === "string") {
      if (utf8ByteLength(current) > maxBytes)
        return "string exceeds the JSON byte limit";
      return void 0;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current))
        return "number must be finite";
      return void 0;
    }
    if (typeof current !== "object")
      return "value is not JSON";
    if (depth > JSON_MAX_DEPTH)
      return "JSON nesting is too deep";
    if (stack.has(current))
      return "JSON value contains a cycle";
    stack.add(current);
    let issue;
    if (Array.isArray(current)) {
      if (current.length > ARRAY_MAX_ITEMS)
        issue = "array exceeds the item limit";
      else {
        for (const item of current) {
          issue = walk2(item, depth + 1);
          if (issue)
            break;
        }
      }
    } else {
      const entries = Object.entries(current);
      if (entries.length > ARRAY_MAX_ITEMS)
        issue = "object exceeds the key limit";
      else {
        for (const [key, item] of entries) {
          if (key.length > ID_MAX_CHARS) {
            issue = "object key is too long";
            break;
          }
          issue = walk2(item, depth + 1);
          if (issue)
            break;
        }
      }
    }
    stack.delete(current);
    return issue;
  }
  return walk2(value, 0);
}
function createJsonValueSchema(maxBytes = JSON_IPC_MAX_BYTES) {
  return external_exports.unknown().superRefine((value, ctx) => {
    const issue = jsonValueIssue(value, maxBytes);
    if (issue) {
      ctx.addIssue({ code: external_exports.ZodIssueCode.custom, message: issue });
      return;
    }
    try {
      if (jsonUtf8ByteLength(value) > maxBytes) {
        ctx.addIssue({
          code: external_exports.ZodIssueCode.custom,
          message: `JSON exceeds ${maxBytes} bytes`
        });
      }
    } catch {
      ctx.addIssue({ code: external_exports.ZodIssueCode.custom, message: "value is not JSON" });
    }
  });
}
var jsonValueSchema = createJsonValueSchema(JSON_IPC_MAX_BYTES);

// ../../packages/shared-contracts/dist/packets/intents.js
var RequirementClauseSchema = external_exports.object({
  id: idSchema,
  v: positiveIntSchema,
  text: shortTextSchema
}).strict();
var ContractVersionSchema = external_exports.object({
  id: idSchema,
  v: positiveIntSchema
}).strict();
var ContractUseSchema = ContractVersionSchema.extend({
  role: external_exports.enum(["consume", "produce"])
}).strict();
var SkillPinSchema = external_exports.object({
  id: idSchema,
  digest: external_exports.string().min(1).max(256)
}).strict();
var GitBaseSchema = external_exports.object({
  branch: external_exports.string().min(1).max(256),
  commit: external_exports.string().min(1).max(128)
}).strict();
var BudgetSchema = external_exports.object({
  usd: microUsdSchema,
  allowance: external_exports.record(external_exports.string().min(1).max(128), ppmSchema),
  local_slots: slotSchema
}).strict();
var LimitsSchema = external_exports.object({
  wall_min: positiveIntSchema,
  max_steps: positiveIntSchema
}).strict();
var AddColumnSchema = external_exports.object({
  name: idSchema,
  type: external_exports.string().min(1).max(64),
  nullable: external_exports.boolean()
}).strict();
var CcrChangeSchema = external_exports.object({
  add_column: AddColumnSchema
}).strict();
var DependencyIntentSchema = external_exports.object({
  package: external_exports.string().min(1).max(214).refine((name) => !/\s/.test(name) && !name.includes("://"), {
    message: "package name must be a bare package specifier"
  }),
  version: external_exports.string().min(1).max(128),
  reason: shortTextSchema
}).strict();
var MigrationIntentSchema = external_exports.object({
  table: idSchema,
  change: CcrChangeSchema,
  reason: shortTextSchema
}).strict();
var RouteWiringNeedSchema = external_exports.object({
  kind: external_exports.literal("route"),
  path: pathSchema,
  component: idSchema
}).strict();
var BarrelWiringNeedSchema = external_exports.object({
  kind: external_exports.literal("barrel"),
  module: pathSchema,
  export_name: idSchema
}).strict();
var LockfileWiringNeedSchema = external_exports.object({
  kind: external_exports.literal("lockfile"),
  package: external_exports.string().min(1).max(214)
}).strict();
var SchemaIndexWiringNeedSchema = external_exports.object({
  kind: external_exports.literal("schema_index"),
  name: idSchema
}).strict();
var WiringNeedSchema = external_exports.discriminatedUnion("kind", [
  RouteWiringNeedSchema,
  BarrelWiringNeedSchema,
  LockfileWiringNeedSchema,
  SchemaIndexWiringNeedSchema
]);
var LocalCheckSchema = external_exports.object({
  cmd: external_exports.string().min(1).max(SHORT_TEXT_MAX_CHARS),
  exit: external_exports.number().int().min(0).max(2147483647).refine((value) => !Object.is(value, -0), {
    message: "signed zero is not an integer unit"
  })
}).strict();
var workerNoteSchema = noteSchema;

// ../../packages/shared-contracts/dist/packets/locators.js
var ImageRegionSchema = external_exports.tuple([
  external_exports.number().nonnegative(),
  external_exports.number().nonnegative(),
  external_exports.number().positive(),
  external_exports.number().positive()
]).refine(([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0, {
  message: "region must be [x, y, w, h] with nonnegative origin and positive dimensions"
});
var jsonPointerSchema = external_exports.string().max(PATH_MAX_CHARS).regex(/^(?:\/(?:[^~/]|~0|~1)*)*$/, {
  message: "jsonPointer must be an RFC 6901 JSON pointer"
});
var TurnLocatorSchema = external_exports.object({
  kind: external_exports.literal("turn"),
  turnId: idSchema,
  start: nonNegativeIntSchema,
  end: nonNegativeIntSchema
}).strict().refine((locator) => locator.end >= locator.start, {
  message: "end must be >= start",
  path: ["end"]
});
var TurnIntakeLocatorSchema = external_exports.object({
  kind: external_exports.literal("turn"),
  turn: idSchema,
  start: nonNegativeIntSchema,
  end: nonNegativeIntSchema
}).strict().refine((locator) => locator.end >= locator.start, {
  message: "end must be >= start",
  path: ["end"]
});
var PdfLocatorSchema = external_exports.object({
  kind: external_exports.literal("pdf"),
  page: positiveIntSchema,
  charStart: nonNegativeIntSchema,
  charEnd: nonNegativeIntSchema,
  bbox: ImageRegionSchema.optional()
}).strict().refine((locator) => locator.charEnd >= locator.charStart, {
  message: "charEnd must be >= charStart",
  path: ["charEnd"]
});
var PdfIntakeLocatorSchema = external_exports.object({
  kind: external_exports.literal("pdf"),
  page: positiveIntSchema,
  char_start: nonNegativeIntSchema,
  char_end: nonNegativeIntSchema,
  bbox: ImageRegionSchema.optional()
}).strict().refine((locator) => locator.char_end >= locator.char_start, {
  message: "char_end must be >= char_start",
  path: ["char_end"]
});
var DocxLocatorSchema = external_exports.object({
  kind: external_exports.literal("docx"),
  paragraph: positiveIntSchema,
  charStart: nonNegativeIntSchema,
  charEnd: nonNegativeIntSchema
}).strict().refine((locator) => locator.charEnd >= locator.charStart, {
  message: "charEnd must be >= charStart",
  path: ["charEnd"]
});
var DocxIntakeLocatorSchema = external_exports.object({
  kind: external_exports.literal("docx"),
  paragraph: positiveIntSchema,
  char_start: nonNegativeIntSchema,
  char_end: nonNegativeIntSchema
}).strict().refine((locator) => locator.char_end >= locator.char_start, {
  message: "char_end must be >= char_start",
  path: ["char_end"]
});
var TextLocatorSchema = external_exports.object({
  kind: external_exports.literal("text"),
  lineStart: positiveIntSchema,
  lineEnd: positiveIntSchema,
  charStart: nonNegativeIntSchema,
  charEnd: nonNegativeIntSchema
}).strict().refine((locator) => locator.lineEnd >= locator.lineStart && locator.charEnd >= locator.charStart, { message: "lineEnd and charEnd must not precede their starts" });
var TextIntakeLocatorSchema = external_exports.object({
  kind: external_exports.literal("text"),
  line_start: positiveIntSchema,
  line_end: positiveIntSchema,
  char_start: nonNegativeIntSchema,
  char_end: nonNegativeIntSchema
}).strict().refine((locator) => locator.line_end >= locator.line_start && locator.char_end >= locator.char_start, { message: "line_end and char_end must not precede their starts" });
var ImageLocatorSchema = external_exports.object({
  kind: external_exports.literal("image"),
  region: ImageRegionSchema,
  ocrText: boundedString(NOTE_MAX_CHARS).optional()
}).strict();
var ImageIntakeRegionLocatorSchema = external_exports.object({
  kind: external_exports.literal("image"),
  region: ImageRegionSchema,
  ocr_text: boundedString(NOTE_MAX_CHARS).nullable().optional()
}).strict();
var ImageIntakeCoordsLocatorSchema = external_exports.object({
  kind: external_exports.literal("image"),
  x: external_exports.number().nonnegative(),
  y: external_exports.number().nonnegative(),
  w: external_exports.number().positive(),
  h: external_exports.number().positive(),
  ocr_text: boundedString(NOTE_MAX_CHARS).nullable().optional()
}).strict();
var SpecLocatorSchema = external_exports.object({
  kind: external_exports.literal("spec"),
  jsonPointer: jsonPointerSchema
}).strict();
var SpecIntakeLocatorSchema = external_exports.object({
  kind: external_exports.literal("spec"),
  pointer: jsonPointerSchema.min(1)
}).strict();
var CanonicalEvidenceLocatorSchema = external_exports.union([
  TurnLocatorSchema,
  PdfLocatorSchema,
  DocxLocatorSchema,
  TextLocatorSchema,
  ImageLocatorSchema,
  SpecLocatorSchema
]);
var EvidenceLocatorSchema = external_exports.union([
  TurnLocatorSchema,
  PdfLocatorSchema,
  DocxLocatorSchema,
  TextLocatorSchema,
  ImageLocatorSchema,
  SpecLocatorSchema,
  TurnIntakeLocatorSchema,
  PdfIntakeLocatorSchema,
  DocxIntakeLocatorSchema,
  TextIntakeLocatorSchema,
  ImageIntakeRegionLocatorSchema,
  ImageIntakeCoordsLocatorSchema,
  SpecIntakeLocatorSchema
]);

// ../../packages/shared-contracts/dist/packets/messages.js
var pathListSchema = external_exports.array(pathSchema).max(ARRAY_MAX_ITEMS);
var intentList = (item) => external_exports.array(item).max(ARRAY_MAX_ITEMS);
var TaskPacketV1Schema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("task-packet@1"),
  task: idSchema,
  attempt: positiveIntSchema,
  epoch: nonNegativeIntSchema,
  brief_version: positiveIntSchema,
  base: GitBaseSchema,
  goal: workerNoteSchema.refine((goal) => goal.trim().length > 0, {
    message: "goal must not be empty"
  }),
  write_scope: pathListSchema,
  must: external_exports.array(RequirementClauseSchema).max(ARRAY_MAX_ITEMS),
  contracts: external_exports.array(ContractUseSchema).max(ARRAY_MAX_ITEMS),
  checks_visible: external_exports.array(idSchema).max(ARRAY_MAX_ITEMS),
  checks_hidden_count: external_exports.number().int().nonnegative().refine((value) => !Object.is(value, -0), {
    message: "signed zero is not an integer unit"
  }),
  should: external_exports.array(RequirementClauseSchema).max(ARRAY_MAX_ITEMS),
  skills: external_exports.array(SkillPinSchema).max(ARRAY_MAX_ITEMS),
  tools: external_exports.array(external_exports.string().min(1).max(128)).max(ARRAY_MAX_ITEMS),
  budget: BudgetSchema,
  limits: LimitsSchema
}).strict());
var CandidateV1Schema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("candidate@1"),
  task: idSchema,
  attempt: positiveIntSchema,
  epoch: nonNegativeIntSchema,
  commit: external_exports.string().min(1).max(128),
  changed_paths: pathListSchema,
  dependency_intents: intentList(DependencyIntentSchema),
  migration_intents: intentList(MigrationIntentSchema).default(() => []),
  wiring_needs: intentList(WiringNeedSchema),
  local_checks: external_exports.array(LocalCheckSchema).max(ARRAY_MAX_ITEMS),
  note: workerNoteSchema
}).strict());
var ExportChangeSchema = external_exports.object({
  symbol: idSchema,
  kind: external_exports.enum(["added", "removed", "modified"])
}).strict();
var DiffstatSchema = external_exports.object({
  files: external_exports.number().int().nonnegative(),
  insertions: external_exports.number().int().nonnegative(),
  deletions: external_exports.number().int().nonnegative()
}).strict().refine((stat) => !Object.is(stat.files, -0) && !Object.is(stat.insertions, -0) && !Object.is(stat.deletions, -0), { message: "signed zero is not an integer unit" });
var MergeInstructionsV1Schema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("merge-instructions@1"),
  task: idSchema,
  commit: external_exports.string().min(1).max(128),
  diffstat: DiffstatSchema,
  exports_changed: external_exports.array(ExportChangeSchema).max(ARRAY_MAX_ITEMS),
  dependency_intents: intentList(DependencyIntentSchema),
  migration_intents: intentList(MigrationIntentSchema),
  wiring_needs: intentList(WiringNeedSchema),
  contracts_verified: external_exports.array(ContractVersionSchema).max(ARRAY_MAX_ITEMS),
  receipt: idSchema
}).strict());
var CCR_CLASSES = ["additive", "breaking"];
var CCR_STATUSES = ["open", "approved", "rejected", "applied"];
var CcrV1Schema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("ccr@1"),
  id: idSchema,
  from_feature: idSchema,
  target: external_exports.string().min(1).max(256),
  change: CcrChangeSchema,
  reason: external_exports.string().min(1).max(4096),
  class: external_exports.enum(CCR_CLASSES),
  status: external_exports.enum(CCR_STATUSES)
}).strict());
var EventV1Schema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("event@1"),
  id: idSchema,
  seq: external_exports.number().int().nonnegative().refine((value) => !Object.is(value, -0), {
    message: "signed zero is not an integer unit"
  }),
  type: idSchema,
  revision: external_exports.number().int().nonnegative().refine((value) => !Object.is(value, -0), {
    message: "signed zero is not an integer unit"
  }),
  subject: idSchema,
  consumers: external_exports.array(external_exports.string().min(1).max(64)).min(1).max(64),
  payload: jsonValueSchema,
  created: external_exports.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/, {
    message: "created must be a UTC ISO-8601 timestamp"
  })
}).strict());

// ../../packages/shared-contracts/dist/packets/checkpoint.js
var EFFECT_STATES = [
  "intended",
  "approved",
  "sent",
  "confirmed",
  "failed",
  "unknown"
];
var PendingEffectSchema = external_exports.object({
  id: idSchema,
  kind: idSchema,
  target: external_exports.string().min(1).max(512),
  payload_hash: digestSchema,
  idempotency_key: external_exports.string().min(1).max(256),
  state: external_exports.enum(EFFECT_STATES)
}).strict();
var versionMapSchema = external_exports.record(external_exports.string().min(1).max(128), external_exports.string().min(1).max(64));
var contractVersionMapSchema = external_exports.record(external_exports.string().min(1).max(256), nonNegativeIntSchema);
var CHECKPOINT_FORMAT_VERSION = 1;
var AttemptCheckpointSchema = external_exports.object({
  format_version: external_exports.literal(CHECKPOINT_FORMAT_VERSION),
  attempt: idSchema,
  step: nonNegativeIntSchema,
  wip_ref: external_exports.string().min(1).max(512).nullable(),
  session_ref: external_exports.string().min(1).max(256).nullable(),
  prompt_versions: versionMapSchema,
  skill_digests: versionMapSchema,
  contract_versions: contractVersionMapSchema,
  pending_effects: external_exports.array(PendingEffectSchema).max(ARRAY_MAX_ITEMS),
  handoff_artifact: external_exports.string().min(1).max(256).nullable(),
  updated_at: unixMsSchema
}).strict();
var AttemptCheckpointV0Schema = external_exports.object({
  format_version: external_exports.literal(0),
  attempt: idSchema,
  step: nonNegativeIntSchema,
  wip_ref: external_exports.string().min(1).max(512).nullable().optional(),
  session_ref: external_exports.string().min(1).max(256).nullable().optional(),
  contract_versions: contractVersionMapSchema.optional(),
  pending_effects: external_exports.array(PendingEffectSchema).max(ARRAY_MAX_ITEMS).optional(),
  handoff_artifact: external_exports.string().min(1).max(256).nullable().optional(),
  updated_at: unixMsSchema
}).strict();
function readFormatVersion(value) {
  const version = value.format_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0 || Object.is(version, -0)) {
    throw new Error("checkpoint format_version must be a nonnegative integer");
  }
  return version;
}
function cloneJson(value) {
  return structuredClone(value);
}
var CheckpointUpcasterRegistry = class {
  byFrom = /* @__PURE__ */ new Map();
  register(upcaster) {
    if (!Number.isInteger(upcaster.fromVersion) || !Number.isInteger(upcaster.toVersion)) {
      throw new Error("checkpoint upcaster versions must be integers");
    }
    if (upcaster.toVersion !== upcaster.fromVersion + 1) {
      throw new Error("checkpoint upcasters must advance exactly one format version");
    }
    if (this.byFrom.has(upcaster.fromVersion)) {
      throw new Error(`checkpoint upcaster already registered for format_version ${upcaster.fromVersion}`);
    }
    this.byFrom.set(upcaster.fromVersion, upcaster);
  }
  upcast(source, targetVersion = CHECKPOINT_FORMAT_VERSION) {
    if (source === null || typeof source !== "object" || Array.isArray(source)) {
      throw new Error("checkpoint must be an object");
    }
    const fingerprint = JSON.stringify(source);
    let current = cloneJson(source);
    let steps = 0;
    while (readFormatVersion(current) < targetVersion) {
      const version = readFormatVersion(current);
      const upcaster = this.byFrom.get(version);
      if (!upcaster) {
        throw new Error(`no checkpoint upcaster registered from format_version ${version}`);
      }
      const next = upcaster.upcast(current);
      if (next === current || next === source) {
        throw new Error("checkpoint upcaster must return a new object");
      }
      current = next;
      steps += 1;
      if (steps > 32) {
        throw new Error("checkpoint upcaster chain exceeded 32 steps");
      }
    }
    if (readFormatVersion(current) !== targetVersion) {
      throw new Error(`checkpoint upcast stopped at format_version ${readFormatVersion(current)}, expected ${targetVersion}`);
    }
    if (JSON.stringify(source) !== fingerprint) {
      throw new Error("checkpoint upcast mutated the source object");
    }
    return cloneJson(current);
  }
};
var checkpointV0ToV1 = {
  fromVersion: 0,
  toVersion: 1,
  upcast(source) {
    const parsed = AttemptCheckpointV0Schema.parse(source);
    return {
      format_version: 1,
      attempt: parsed.attempt,
      step: parsed.step,
      wip_ref: parsed.wip_ref ?? null,
      session_ref: parsed.session_ref ?? null,
      prompt_versions: {},
      skill_digests: {},
      contract_versions: parsed.contract_versions ?? {},
      pending_effects: parsed.pending_effects ?? [],
      handoff_artifact: parsed.handoff_artifact ?? null,
      updated_at: parsed.updated_at
    };
  }
};
var defaultCheckpointUpcasters = new CheckpointUpcasterRegistry();
defaultCheckpointUpcasters.register(checkpointV0ToV1);

// ../../packages/shared-contracts/dist/packets/receipt.js
var SANDBOX_TIERS = ["A", "B", "C", "D", "E"];
var CHECK_STATUSES = ["pass", "fail", "skip", "missing", "error"];
var STATIC_AUDIT_RULES = [
  "unfinished_markers",
  "stub_bodies",
  "swallowed_errors",
  "dead_controls",
  "hard_coded_data",
  "test_tampering",
  "type_escapes",
  "unreachable_code",
  "unused_planned_fields",
  "unregistered_names",
  "missing_assets",
  "missing_contract_surface",
  "truncated_files",
  "out_of_scope_edits",
  "secret_in_diff",
  "diff_smaller_than_estimate",
  "complexity_below_rules",
  "special_casing"
];
var SandboxMetadataSchema = external_exports.object({
  tier: external_exports.enum(SANDBOX_TIERS).nullable(),
  unsandboxed: external_exports.boolean()
}).strict().refine((sandbox) => sandbox.unsandboxed ? sandbox.tier === null : sandbox.tier !== null, {
  message: "unsandboxed receipts use a null tier; sandboxed receipts name tier A-E"
});
var CheckOutcomeSchema = external_exports.object({
  check_id: idSchema,
  check_version: positiveIntSchema,
  artifact_digest: digestSchema,
  status: external_exports.enum(CHECK_STATUSES),
  collected_count: nonNegativeIntSchema
}).strict().refine((check) => !(check.status === "pass" && check.collected_count === 0), {
  message: "a passing check must collect at least one case (missing or zero collected tests never pass)",
  path: ["collected_count"]
});
var CheckCountsSchema = external_exports.object({
  pass: nonNegativeIntSchema,
  fail: nonNegativeIntSchema,
  skip: nonNegativeIntSchema,
  missing: nonNegativeIntSchema,
  error: nonNegativeIntSchema
}).strict();
var StaticFindingSchema = external_exports.object({
  rule_id: external_exports.enum(STATIC_AUDIT_RULES),
  file: external_exports.string().min(1).max(4096),
  line: positiveIntSchema.optional(),
  column: positiveIntSchema.optional(),
  snippet: external_exports.string().max(2e3).optional(),
  message: external_exports.string().min(1).max(4096),
  remediation: external_exports.string().max(4096).optional()
}).strict();
var StaticAuditReportSchema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("static-audit@1"),
  artifact_digest: digestSchema,
  coverage_mode: external_exports.enum(["full", "reduced_text_only"]),
  hard: external_exports.array(StaticFindingSchema).max(ARRAY_MAX_ITEMS),
  soft: external_exports.array(StaticFindingSchema).max(ARRAY_MAX_ITEMS),
  sandbox: SandboxMetadataSchema
}).strict());
var VerificationReceiptSchema = withinJsonByteLimit(external_exports.object({
  schema: external_exports.literal("verification-receipt@1"),
  id: idSchema,
  task: idSchema,
  attempt: idSchema,
  artifact_digest: digestSchema,
  checks: external_exports.array(CheckOutcomeSchema).max(ARRAY_MAX_ITEMS),
  counts: CheckCountsSchema,
  sandbox: SandboxMetadataSchema,
  static_audit: StaticAuditReportSchema.optional()
}).strict().superRefine((receipt, ctx) => {
  const tally = { pass: 0, fail: 0, skip: 0, missing: 0, error: 0 };
  for (const check of receipt.checks) {
    tally[check.status] += 1;
  }
  for (const status of CHECK_STATUSES) {
    if (tally[status] !== receipt.counts[status]) {
      ctx.addIssue({
        code: external_exports.ZodIssueCode.custom,
        path: ["counts", status],
        message: `counts.${status} must equal the number of ${status} checks`
      });
    }
  }
  if (receipt.static_audit && receipt.static_audit.artifact_digest !== receipt.artifact_digest) {
    ctx.addIssue({
      code: external_exports.ZodIssueCode.custom,
      path: ["static_audit", "artifact_digest"],
      message: "static audit artifact_digest must match the receipt"
    });
  }
}));

// ../../packages/shared-contracts/dist/packets/worker-event.js
var WORKER_TOOL_KINDS = ["read", "search", "edit", "shell", "web", "mcp"];
var WORKER_ERROR_KINDS = [
  "auth",
  "rate_limit",
  "usage_limit",
  "billing",
  "overloaded",
  "context_overflow",
  "other"
];
var workerSchema = external_exports.literal("worker-event@1");
var WorkerEventSchema = external_exports.discriminatedUnion("type", [
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("session.started"),
    session_ref: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("session.ended"),
    session_ref: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("turn.started"),
    session_ref: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("turn.completed"),
    session_ref: idSchema,
    stop_reason: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("plan.updated"),
    steps: external_exports.array(shortTextSchema).max(ARRAY_MAX_ITEMS)
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("tool.requested"),
    kind: external_exports.enum(WORKER_TOOL_KINDS),
    args: jsonValueSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("permission.requested"),
    id: idSchema,
    tool: idSchema,
    args: jsonValueSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("tool.completed"),
    result: noteSchema,
    exit_code: external_exports.number().int().min(0).max(2147483647).refine((value) => !Object.is(value, -0), {
      message: "signed zero is not an integer unit"
    })
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("file.changed"),
    paths: external_exports.array(pathSchema).min(1).max(ARRAY_MAX_ITEMS)
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("input.requested"),
    question: shortTextSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("subagent.started"),
    session_ref: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("subagent.stopped"),
    session_ref: idSchema
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("usage"),
    tokens: nonNegativeIntSchema,
    cost_micro_usd: microUsdSchema.optional()
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("rate_limit"),
    status: idSchema,
    resets_at: unixMsSchema.optional(),
    used_ppm: integerUnits({ max: 1e6 }).optional()
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("error"),
    kind: external_exports.enum(WORKER_ERROR_KINDS),
    message: noteSchema.optional()
  }).strict(),
  external_exports.object({
    schema: workerSchema,
    type: external_exports.literal("message.delta"),
    text: noteSchema
  }).strict()
]);

// ../../packages/shared-contracts/dist/prompts/common.js
var APPROVED_BASES = [
  "explicit",
  "derived",
  "delegated",
  "defaulted",
  "proposed",
  "observed"
];
var ApprovedBasisSchema = external_exports.enum(APPROVED_BASES);
var DiscoverySettledBasisSchema = external_exports.enum(["explicit", "derived", "delegated"]);
var TOUCHES_TAGS = [
  "personal_data",
  "credentials",
  "money",
  "user_content",
  "authn",
  "authz",
  "session",
  "scheduling",
  "time_display",
  "file_upload",
  "file_download",
  "external_api",
  "inbound_webhook",
  "outbound_message",
  "background_job",
  "realtime",
  "destructive_write",
  "bulk_write",
  "migration",
  "search",
  "form_input",
  "route",
  "interactive_ui",
  "logging",
  "config_env",
  "caching",
  "rate_limited",
  "concurrent_edit"
];
var TouchesTagSchema = external_exports.enum(TOUCHES_TAGS);
var IdSchema = external_exports.string().trim().min(1).refine((value) => !/\s/.test(value), "id must not contain whitespace");
var TextSchema = external_exports.string().trim().min(1);
var VerbatimTextSchema = external_exports.string().min(1).refine((value) => value.trim().length > 0, "text must not be blank");
var NonNegativeIntSchema = external_exports.number().int().nonnegative();
var PositiveIntSchema = external_exports.number().int().positive();
var UnitIntervalSchema = external_exports.number().min(0).max(1);
var OpeningRubricIdSchema = external_exports.string().regex(/^opening\.[1-5]$/);
function addIssue(ctx, path17, message) {
  ctx.addIssue({
    code: external_exports.ZodIssueCode.custom,
    path: path17,
    message
  });
}
var QuotedTextSchema = external_exports.string().min(1).refine((value) => value.trim().length > 0, "quote must not be blank");
var TurnEvidenceSchema = external_exports.object({
  turn: IdSchema,
  start: NonNegativeIntSchema.optional(),
  end: PositiveIntSchema.optional(),
  quote: QuotedTextSchema
}).strict().superRefine((value, ctx) => {
  if (value.start !== void 0 && value.end !== void 0 && value.end <= value.start) {
    addIssue(ctx, ["end"], "end must be greater than start");
  }
});
var ResearchQuoteSchema = external_exports.string().trim().min(10);
var IsoDateSchema = external_exports.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}, "date must be a real calendar day");
var HttpUrlSchema = external_exports.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "url must use http or https");
var ScopePredicateSchema = external_exports.object({
  any: external_exports.array(TouchesTagSchema).default([]),
  all: external_exports.array(TouchesTagSchema).default([])
}).strict().superRefine((value, ctx) => {
  if (value.any.length === 0 && value.all.length === 0) {
    addIssue(ctx, [], "scope predicate must list at least one tag in any or all");
  }
});
var LocatorSchema = EvidenceLocatorSchema;
function refineLocator(locator, ctx, path17) {
  if (locator.kind === "turn") {
    if (locator.end <= locator.start) {
      addIssue(ctx, [...path17, "end"], "end must be greater than start");
    }
    return;
  }
  if (locator.kind === "pdf" || locator.kind === "docx" || locator.kind === "text") {
    const start = "charStart" in locator ? locator.charStart : locator.char_start;
    const end = "charEnd" in locator ? locator.charEnd : locator.char_end;
    const endField = "charEnd" in locator ? "charEnd" : "char_end";
    if (end <= start) {
      addIssue(ctx, [...path17, endField], "end must be greater than start");
    }
  }
  if (locator.kind === "text") {
    const lineStart = "lineStart" in locator ? locator.lineStart : locator.line_start;
    const lineEnd = "lineEnd" in locator ? locator.lineEnd : locator.line_end;
    const lineEndField = "lineEnd" in locator ? "lineEnd" : "line_end";
    const lineStartField = "lineStart" in locator ? "lineStart" : "line_start";
    if (lineEnd < lineStart) {
      addIssue(ctx, [...path17, lineEndField], `${lineEndField} must be >= ${lineStartField}`);
    }
  }
}
var ScreenActionSchema = external_exports.object({
  button: TextSchema,
  variant: external_exports.enum(["primary", "secondary", "danger"])
}).strict();
var ScreenRegionSchema = external_exports.object({
  slot: external_exports.enum(["header", "main", "nav", "footer", "aside"]),
  title: external_exports.string().nullable(),
  component: external_exports.string().nullable(),
  actions: external_exports.array(ScreenActionSchema),
  columns: external_exports.array(TextSchema),
  empty_state: external_exports.string().nullable()
}).strict();
var ScreenSpecSchema = external_exports.object({
  screen: IdSchema,
  route: TextSchema,
  template: external_exports.enum(["app-shell", "page-header", "list-detail", "form", "empty", "error"]),
  regions: external_exports.array(ScreenRegionSchema),
  states: external_exports.array(external_exports.enum(["loading", "empty", "populated", "error"])).min(1),
  density: external_exports.enum(["compact", "balanced", "comfortable"]),
  references: external_exports.array(TextSchema)
}).strict();
var FieldPairSchema = external_exports.object({
  key: IdSchema,
  value: external_exports.union([external_exports.string(), external_exports.number().int(), external_exports.boolean(), external_exports.null()])
}).strict();
var EARS_TEXT_PATTERN = /^(?:when\s+.+,\s+|while\s+.+,\s+|if\s+.+,\s+then\s+|where\s+.+,\s+)?the\s+\S.+\bshall\b\s+\S.+$/i;

// ../../packages/shared-contracts/dist/packets/discovery-rpc.js
var ProjectOpenParamsSchema = external_exports.object({
  workspaceDir: pathSchema.refine((value) => value.trim().length > 0, {
    message: "workspaceDir must not be empty"
  })
}).strict();
var ProjectCreateParamsSchema = external_exports.object({
  workspaceDir: pathSchema.refine((value) => value.trim().length > 0, {
    message: "workspaceDir must not be empty"
  }),
  title: shortTextSchema.refine((value) => value.trim().length > 0, {
    message: "title must not be empty"
  }),
  workItemId: idSchema.optional(),
  separate: external_exports.boolean().optional(),
  inPlace: external_exports.boolean().optional()
}).strict();
var IntakeAttachmentSchema = external_exports.object({
  fileName: shortTextSchema.refine((value) => value.trim().length > 0, {
    message: "fileName must not be empty"
  }),
  mimeType: shortTextSchema.optional(),
  base64Data: external_exports.string().min(1).max(1e7)
}).strict();
var DiscoveryAnswerParamsSchema = external_exports.object({
  workItemId: idSchema.optional(),
  /** The chat thread (OpenCode session) answering. Scopes the transcript the answer's model reads and labels the turn. */
  threadId: idSchema.optional(),
  questionId: idSchema,
  optionsVersion: nonNegativeIntSchema.optional(),
  selectedOptionIds: external_exports.array(idSchema).max(32).optional(),
  freeText: noteSchema.optional(),
  attachments: external_exports.array(IntakeAttachmentSchema).max(10).optional()
}).strict().refine((value) => value.selectedOptionIds !== void 0 && value.selectedOptionIds.length > 0 || typeof value.freeText === "string" && value.freeText.trim().length > 0 || value.attachments !== void 0 && value.attachments.length > 0, { message: "selectedOptionIds, non-empty freeText, or attachments is required" });
var DiscoveryAcceptRecommendedParamsSchema = external_exports.object({
  workItemId: idSchema.optional(),
  /** The chat thread asking. Scopes the transcript the must-ask floor reads. */
  threadId: idSchema.optional(),
  batchId: idSchema.optional(),
  scope: external_exports.enum(["batch", "open"]).optional(),
  includeMustAsk: external_exports.boolean().optional()
}).strict();
var DiscoveryAutopilotParamsSchema = external_exports.object({
  workItemId: idSchema.optional(),
  threadId: idSchema.optional(),
  enabled: external_exports.boolean().optional(),
  cancelAfter: nonNegativeIntSchema.optional()
}).strict();
var DiscoverySkipOrDeferParamsSchema = external_exports.object({
  workItemId: idSchema.optional(),
  threadId: idSchema.optional(),
  questionId: idSchema,
  reason: shortTextSchema.optional(),
  revisitWave: shortTextSchema.optional()
}).strict();
var DiscoveryRephraseParamsSchema = external_exports.object({
  workItemId: idSchema.optional(),
  questionId: idSchema
}).strict();
var DiscoveryQuestionOptionSchema = external_exports.object({
  id: idSchema,
  label: shortTextSchema,
  recommended: external_exports.boolean()
}).strict();
var DiscoveryQuestionItemSchema = external_exports.object({
  decisionId: idSchema,
  questionId: idSchema,
  criterionId: idSchema,
  text: noteSchema,
  whyAsking: shortTextSchema.nullable(),
  status: shortTextSchema,
  options: external_exports.array(DiscoveryQuestionOptionSchema),
  optionsVersion: nonNegativeIntSchema,
  rephrased: external_exports.boolean().optional(),
  offerDefaultOrDefer: external_exports.boolean().optional(),
  mustAsk: external_exports.boolean().optional()
}).strict();
var DiscoveryQuestionCardSchema = external_exports.object({
  batchId: idSchema,
  cursor: nonNegativeIntSchema,
  status: external_exports.enum(["open", "answered", "superseded"]),
  questions: external_exports.array(DiscoveryQuestionItemSchema)
}).strict();
var DiscoveryReadinessKnownSchema = external_exports.object({
  settledTotal: nonNegativeIntSchema,
  activeDenominator: nonNegativeIntSchema,
  explicitCount: nonNegativeIntSchema,
  derivedCount: nonNegativeIntSchema,
  delegatedCount: nonNegativeIntSchema,
  defaultedCount: nonNegativeIntSchema,
  observedCount: nonNegativeIntSchema,
  deferredCount: nonNegativeIntSchema,
  openMustAsk: nonNegativeIntSchema,
  openStandard: nonNegativeIntSchema,
  partial: nonNegativeIntSchema,
  missing: nonNegativeIntSchema,
  conflict: nonNegativeIntSchema,
  pendingVerification: nonNegativeIntSchema,
  blockingCount: nonNegativeIntSchema
}).strict();
var DiscoveryReadinessBlockerSchema = external_exports.object({
  decisionId: idSchema,
  criterionId: idSchema,
  label: shortTextSchema,
  kind: external_exports.enum([
    "conflict",
    "must_ask",
    "open_standard",
    "pending_verification",
    "partial",
    "missing",
    "prereq"
  ])
}).strict();
var DiscoveryReadinessCanStartSchema = external_exports.object({
  ready: external_exports.boolean(),
  disposition: external_exports.enum(["active", "not_applicable", "awaiting_definition"]),
  headline: shortTextSchema,
  blockers: external_exports.array(DiscoveryReadinessBlockerSchema)
}).strict();
var DiscoveryReadinessSchema = external_exports.object({
  known: DiscoveryReadinessKnownSchema,
  canStart: DiscoveryReadinessCanStartSchema
}).strict();
var ChosenForYouEntrySchema = external_exports.object({
  criterionId: idSchema,
  criterionLabel: shortTextSchema,
  decisionId: idSchema,
  basis: external_exports.enum(["delegated", "defaulted"]),
  value: shortTextSchema,
  rationale: noteSchema,
  limits: external_exports.array(shortTextSchema).optional()
}).strict();
var AutopilotStateSchema = external_exports.object({
  enabled: external_exports.boolean(),
  halted: external_exports.boolean(),
  haltReason: external_exports.string().nullable(),
  haltCriterionId: external_exports.string().nullable(),
  badge: external_exports.string().nullable(),
  settledCriterionIds: external_exports.array(idSchema),
  remainingBlockers: external_exports.array(idSchema),
  reachedReadinessGate: external_exports.boolean()
}).strict();
var OpeningReviewSnapshotSchema = external_exports.object({
  rubricsCovered: external_exports.array(OpeningRubricIdSchema),
  rubricsOpen: external_exports.array(OpeningRubricIdSchema),
  followUp: external_exports.object({
    rubricId: OpeningRubricIdSchema,
    prompt: noteSchema
  }).strict().nullable(),
  creditsCount: nonNegativeIntSchema,
  rejectedClaimsCount: nonNegativeIntSchema
}).strict();
var DiscoveryHistorySummarySchema = external_exports.object({
  turnCount: nonNegativeIntSchema,
  lastUpdatedAt: nonNegativeIntSchema.nullable(),
  settledCriteria: external_exports.array(idSchema),
  deferredCriteria: external_exports.array(idSchema)
}).strict();
var TakenFromTextEntrySchema = external_exports.object({
  criterionId: idSchema,
  criterionLabel: shortTextSchema,
  decisionId: idSchema,
  value: shortTextSchema,
  from: shortTextSchema,
  quote: noteSchema
}).strict();
var PlanChangeEntrySchema = external_exports.object({
  id: idSchema,
  text: noteSchema,
  state: external_exports.enum(["waiting", "used"])
}).strict();
var DiscoverySnapshotSectionSchema = external_exports.object({
  phase: shortTextSchema,
  readiness: DiscoveryReadinessSchema,
  currentCard: DiscoveryQuestionCardSchema.nullable(),
  chosenForYou: external_exports.array(ChosenForYouEntrySchema),
  takenFromText: external_exports.array(TakenFromTextEntrySchema).optional(),
  planChanges: external_exports.array(PlanChangeEntrySchema).optional(),
  /** The owner asked for a plan and no code, and has not started a build. */
  planOnly: external_exports.boolean().optional(),
  autopilotState: AutopilotStateSchema,
  openingReview: OpeningReviewSnapshotSchema.nullable(),
  historySummary: DiscoveryHistorySummarySchema
}).strict();
var ProjectSnapshotInfoSchema = external_exports.object({
  projectId: idSchema,
  workItemId: idSchema,
  workspaceDir: pathSchema,
  title: shortTextSchema,
  phase: shortTextSchema,
  stateDbPath: pathSchema.optional(),
  turnCount: nonNegativeIntSchema.optional(),
  hasActiveCard: external_exports.boolean().optional(),
  /** The folder was deleted or moved after the project was made. */
  folderMissing: external_exports.boolean().optional()
}).strict();
var GATEWAY_ROLES = [
  "discoveryPrimary",
  "discoveryStrongerReviewer",
  "planner",
  "worker",
  "architect",
  "featurePlanner",
  "taskAuthor",
  "narrativeWriter"
];
var GatewayRoleModelsSchema = external_exports.object(Object.fromEntries(GATEWAY_ROLES.map((role) => [role, shortTextSchema.optional()]))).strict();
var ModelRoutingSnapshotSectionSchema = external_exports.object({
  activeProvider: external_exports.string().nullable(),
  configured: external_exports.boolean(),
  roles: GatewayRoleModelsSchema,
  spentMicroUsd: nonNegativeIntSchema,
  reservedMicroUsd: nonNegativeIntSchema,
  capMicroUsd: nonNegativeIntSchema,
  /** Roles the person routed to a chosen backend in Connections; that model is used instead of `roles[role]`. */
  routes: external_exports.record(external_exports.string().max(64), external_exports.object({ kind: external_exports.string().max(16), id: external_exports.string().max(64), model: external_exports.string().max(200) }).strict()).optional()
}).strict();

// ../../packages/shared-contracts/dist/packets/rpc.js
var JSON_RPC_CHANNEL = 0;
var BINARY_STREAM_CHANNEL = 1;
var jsonrpc = external_exports.literal("2.0");
var JsonRpcIdSchema = external_exports.union([external_exports.string().min(1).max(256), nonNegativeIntSchema]);
var OpIdSchema = external_exports.string().min(1).max(128).refine((value) => value.trim().length > 0, { message: "op_id must be non-empty" });
var protocolSchema = external_exports.string().regex(/^1\.\d+$/, {
  message: 'protocol must be a 1.x minor version such as "1.0"'
});
var READ_ONLY_RPC_METHODS = [
  "session.hello",
  "session.ping",
  "project.list",
  "node.get",
  "node.search",
  "graph.view",
  "impact.preview",
  "plan.preview",
  "inbox.list",
  "artifact.open",
  "diff.get",
  "preview.url",
  "settings.get",
  "events.subscribe",
  "snapshot.get"
];
var MUTATING_RPC_METHODS = [
  "project.open",
  "project.close",
  "chat.send",
  "question.answer",
  "batch.accept",
  "build.start",
  "build.pauseAll",
  "build.stop",
  "build.resume",
  "task.retry",
  "task.takeOver",
  "inbox.resolve",
  "preview.start",
  "settings.set",
  "diag.export"
];
var RPC_METHODS = [...READ_ONLY_RPC_METHODS, ...MUTATING_RPC_METHODS];
function readOnlyRequest(method, params) {
  return external_exports.object({
    jsonrpc,
    id: JsonRpcIdSchema,
    method: external_exports.literal(method),
    params
  }).strict();
}
function mutatingRequest(method, params) {
  return external_exports.object({
    jsonrpc,
    id: JsonRpcIdSchema,
    method: external_exports.literal(method),
    op_id: OpIdSchema,
    params
  }).strict();
}
var emptyParams = external_exports.object({}).strict();
var projectParams = external_exports.object({ project_id: idSchema }).strict();
var SessionHelloParamsSchema = external_exports.object({
  token: external_exports.string().min(1).max(512),
  protocol: protocolSchema,
  client: external_exports.object({
    name: idSchema,
    version: external_exports.string().min(1).max(64)
  }).strict()
}).strict();
var ChatSendParamsSchema = external_exports.object({
  project: idSchema.optional(),
  target: idSchema.nullable(),
  text: noteSchema.refine((text2) => text2.trim().length > 0, { message: "text must not be empty" }),
  clauses: external_exports.array(external_exports.string().min(1).max(4096)).max(100),
  attachments: external_exports.array(IntakeAttachmentSchema).max(10).optional(),
  workItemId: idSchema.optional(),
  resumeFrom: external_exports.object({
    turnId: idSchema,
    offset: external_exports.number().int().min(0)
  }).strict().optional()
}).strict();
var QuestionAnswerParamsSchema = external_exports.object({
  project: idSchema.optional(),
  question_id: idSchema,
  answer: noteSchema.refine((answer) => answer.trim().length > 0, {
    message: "answer must not be empty"
  })
}).strict();
var BatchAcceptParamsSchema = external_exports.object({
  project: idSchema.optional(),
  batch_id: idSchema
}).strict();
var NodeGetParamsSchema = external_exports.object({
  project: idSchema.optional(),
  id: idSchema
}).strict();
var NodeSearchParamsSchema = external_exports.object({
  project: idSchema.optional(),
  query: external_exports.string().min(1).max(1024),
  limit: external_exports.number().int().positive().max(100).optional()
}).strict();
var GraphViewParamsSchema = external_exports.object({
  project: idSchema.optional(),
  view: idSchema,
  filter: external_exports.record(external_exports.string().min(1).max(64), external_exports.string().max(512)).optional()
}).strict();
var ImpactPreviewParamsSchema = external_exports.object({
  project: idSchema.optional(),
  change: createJsonValueSchema(JSON_IPC_MAX_BYTES)
}).strict();
var PlanPreviewParamsSchema = external_exports.object({
  project: idSchema.optional(),
  feature: idSchema.optional()
}).strict();
var InboxListParamsSchema = external_exports.object({
  project: idSchema.optional(),
  status: external_exports.enum(["open", "answered", "superseded", "dismissed"]).optional()
}).strict();
var InboxResolveParamsSchema = external_exports.object({
  project: idSchema.optional(),
  id: idSchema,
  resolution: external_exports.enum(["answered", "dismissed", "superseded"]),
  /** What the developer said, kept with the question and given to later agents. */
  answer: external_exports.string().max(4e3).optional()
}).strict();
var ArtifactOpenParamsSchema = external_exports.object({
  project: idSchema.optional(),
  id: idSchema,
  range: external_exports.object({
    start: nonNegativeIntSchema,
    end: nonNegativeIntSchema
  }).strict().refine((range) => range.end >= range.start, { message: "range end must be >= start" }).optional()
}).strict();
var DiffGetParamsSchema = external_exports.object({
  project: idSchema.optional(),
  task: idSchema,
  file: pathSchema,
  hunks: external_exports.array(nonNegativeIntSchema).max(ARRAY_MAX_ITEMS).optional()
}).strict();
var TaskActionParamsSchema = external_exports.object({
  project: idSchema.optional(),
  task: idSchema
}).strict();
var TaskRetryParamsSchema = TaskActionParamsSchema;
var TaskTakeOverParamsSchema = TaskActionParamsSchema;
var SettingsGetParamsSchema = external_exports.object({
  project: idSchema.optional(),
  key: external_exports.string().min(1).max(256).optional()
}).strict();
var SettingsSetParamsSchema = external_exports.object({
  project: idSchema.optional(),
  key: external_exports.string().min(1).max(256),
  value: createJsonValueSchema(JSON_IPC_MAX_BYTES)
}).strict();
var DiagExportParamsSchema = external_exports.object({
  project: idSchema.optional(),
  from: nonNegativeIntSchema.optional(),
  to: nonNegativeIntSchema.optional()
}).strict().refine((range) => range.from === void 0 || range.to === void 0 || range.to >= range.from, {
  message: "to must be >= from"
});
var EventsSubscribeParamsSchema = external_exports.object({
  project: idSchema,
  topics: external_exports.array(external_exports.string().min(1).max(128)).min(1).max(64),
  since_seq: nonNegativeIntSchema,
  stream_epoch: nonNegativeIntSchema.optional()
}).strict();
var SnapshotGetParamsSchema = external_exports.object({
  project: idSchema,
  views: external_exports.array(external_exports.string().min(1).max(128)).min(1).max(32),
  cursor: external_exports.string().min(1).max(256).optional()
}).strict();
var SessionHelloRequestSchema = readOnlyRequest("session.hello", SessionHelloParamsSchema);
var SessionPingRequestSchema = readOnlyRequest("session.ping", emptyParams);
var ProjectListRequestSchema = readOnlyRequest("project.list", emptyParams);
var NodeGetRequestSchema = readOnlyRequest("node.get", NodeGetParamsSchema);
var NodeSearchRequestSchema = readOnlyRequest("node.search", NodeSearchParamsSchema);
var GraphViewRequestSchema = readOnlyRequest("graph.view", GraphViewParamsSchema);
var ImpactPreviewRequestSchema = readOnlyRequest("impact.preview", ImpactPreviewParamsSchema);
var PlanPreviewRequestSchema = readOnlyRequest("plan.preview", PlanPreviewParamsSchema);
var InboxListRequestSchema = readOnlyRequest("inbox.list", InboxListParamsSchema);
var ArtifactOpenRequestSchema = readOnlyRequest("artifact.open", ArtifactOpenParamsSchema);
var DiffGetRequestSchema = readOnlyRequest("diff.get", DiffGetParamsSchema);
var PreviewUrlRequestSchema = readOnlyRequest("preview.url", projectParams);
var SettingsGetRequestSchema = readOnlyRequest("settings.get", SettingsGetParamsSchema);
var EventsSubscribeRequestSchema = readOnlyRequest("events.subscribe", EventsSubscribeParamsSchema);
var SnapshotGetRequestSchema = readOnlyRequest("snapshot.get", SnapshotGetParamsSchema);
var ProjectOpenRequestSchema = mutatingRequest("project.open", projectParams);
var ProjectCloseRequestSchema = mutatingRequest("project.close", projectParams);
var ChatSendRequestSchema = mutatingRequest("chat.send", ChatSendParamsSchema);
var QuestionAnswerRequestSchema = mutatingRequest("question.answer", QuestionAnswerParamsSchema);
var BatchAcceptRequestSchema = mutatingRequest("batch.accept", BatchAcceptParamsSchema);
var BuildStartRequestSchema = mutatingRequest("build.start", projectParams);
var BuildPauseAllRequestSchema = mutatingRequest("build.pauseAll", projectParams);
var BuildStopRequestSchema = mutatingRequest("build.stop", projectParams);
var BuildResumeRequestSchema = mutatingRequest("build.resume", projectParams);
var TaskRetryRequestSchema = mutatingRequest("task.retry", TaskRetryParamsSchema);
var TaskTakeOverRequestSchema = mutatingRequest("task.takeOver", TaskTakeOverParamsSchema);
var InboxResolveRequestSchema = mutatingRequest("inbox.resolve", InboxResolveParamsSchema);
var PreviewStartRequestSchema = mutatingRequest("preview.start", projectParams);
var SettingsSetRequestSchema = mutatingRequest("settings.set", SettingsSetParamsSchema);
var DiagExportRequestSchema = mutatingRequest("diag.export", DiagExportParamsSchema);
var JsonRpcRequestSchema = withinJsonByteLimit(external_exports.discriminatedUnion("method", [
  SessionHelloRequestSchema,
  SessionPingRequestSchema,
  ProjectListRequestSchema,
  NodeGetRequestSchema,
  NodeSearchRequestSchema,
  GraphViewRequestSchema,
  ImpactPreviewRequestSchema,
  PlanPreviewRequestSchema,
  InboxListRequestSchema,
  ArtifactOpenRequestSchema,
  DiffGetRequestSchema,
  PreviewUrlRequestSchema,
  SettingsGetRequestSchema,
  EventsSubscribeRequestSchema,
  SnapshotGetRequestSchema,
  ProjectOpenRequestSchema,
  ProjectCloseRequestSchema,
  ChatSendRequestSchema,
  QuestionAnswerRequestSchema,
  BatchAcceptRequestSchema,
  BuildStartRequestSchema,
  BuildPauseAllRequestSchema,
  BuildResumeRequestSchema,
  BuildStopRequestSchema,
  TaskRetryRequestSchema,
  TaskTakeOverRequestSchema,
  InboxResolveRequestSchema,
  PreviewStartRequestSchema,
  SettingsSetRequestSchema,
  DiagExportRequestSchema
]));
var ConnectionsSaveKeyParamsSchema = external_exports.object({
  projectId: external_exports.string().min(1).max(256),
  label: external_exports.string().min(1).max(256),
  rawKey: external_exports.string().min(1).max(4096),
  provider: external_exports.string().min(1).max(64)
}).strict();
var ConnectionsUsageParamsSchema = external_exports.object({
  op: external_exports.enum(["insert", "summarize"]),
  receipts: external_exports.array(external_exports.record(external_exports.string(), external_exports.unknown())).max(1e4).optional(),
  currency: external_exports.enum(["micro_usd", "allowance_ppm", "local"]).optional(),
  search: external_exports.string().max(256).optional(),
  limit: external_exports.number().int().nonnegative().max(1e4).optional(),
  offset: external_exports.number().int().nonnegative().optional()
}).strict();
var EventsBatchParamsSchema = external_exports.object({
  from_seq: nonNegativeIntSchema,
  to_seq: nonNegativeIntSchema,
  events: external_exports.array(EventV1Schema).max(ARRAY_MAX_ITEMS)
}).catchall(external_exports.unknown()).refine((batch) => batch.to_seq >= batch.from_seq, {
  message: "to_seq must be >= from_seq"
});
var EventsBatchNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("events.batch"),
  params: EventsBatchParamsSchema
}).catchall(external_exports.unknown());
var ResyncRequiredNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("resync_required"),
  params: external_exports.object({
    project: idSchema,
    reason: external_exports.enum(["outbox_expired", "stream_epoch_changed"]),
    stream_epoch: nonNegativeIntSchema.optional()
  }).catchall(external_exports.unknown())
}).catchall(external_exports.unknown());
var TelemetryNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("telemetry"),
  params: external_exports.object({
    name: idSchema,
    fields: external_exports.record(external_exports.string().min(1).max(64), external_exports.union([external_exports.string().max(4096), external_exports.number(), external_exports.boolean(), external_exports.null()]))
  }).catchall(external_exports.unknown())
}).catchall(external_exports.unknown());
var DaemonNotificationSchema = external_exports.discriminatedUnion("method", [
  EventsBatchNotificationSchema,
  ResyncRequiredNotificationSchema,
  TelemetryNotificationSchema
]);
var StreamCreditGrantSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("stream.credit"),
  params: external_exports.object({
    stream_id: nonNegativeIntSchema,
    credits: external_exports.number().int().positive().max(1024)
  }).strict()
}).strict();
var StreamCreditNotificationSchema = StreamCreditGrantSchema;
var StreamCancelNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("stream.cancel"),
  params: external_exports.object({
    stream_id: nonNegativeIntSchema,
    reason: shortTextSchema.optional()
  }).strict()
}).strict();
var StreamEndNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("stream.end"),
  params: external_exports.object({
    stream_id: nonNegativeIntSchema,
    bytes_sent: nonNegativeIntSchema,
    sha256: digestSchema.optional()
  }).catchall(external_exports.unknown())
}).catchall(external_exports.unknown());
var StreamErrorNotificationSchema = external_exports.object({
  jsonrpc,
  method: external_exports.literal("stream.error"),
  params: external_exports.object({
    stream_id: nonNegativeIntSchema,
    code: idSchema,
    message: external_exports.string().min(1).max(8192)
  }).catchall(external_exports.unknown())
}).catchall(external_exports.unknown());
var StreamControlNotificationSchema = external_exports.discriminatedUnion("method", [
  StreamCreditNotificationSchema,
  StreamCancelNotificationSchema,
  StreamEndNotificationSchema,
  StreamErrorNotificationSchema
]);
var JsonRpcSuccessResponseSchema = external_exports.object({
  jsonrpc,
  id: JsonRpcIdSchema,
  result: external_exports.unknown()
}).catchall(external_exports.unknown()).refine((response) => Object.hasOwn(response, "result") && !Object.hasOwn(response, "error"), {
  message: "JSON-RPC success response must include result and omit error"
});
var JsonRpcErrorObjectSchema = external_exports.object({
  code: external_exports.number().int(),
  message: external_exports.string().min(1).max(8192),
  data: external_exports.unknown().optional()
}).catchall(external_exports.unknown());
var JsonRpcErrorResponseSchema = external_exports.object({
  jsonrpc,
  id: JsonRpcIdSchema.nullable(),
  error: JsonRpcErrorObjectSchema
}).catchall(external_exports.unknown()).refine((response) => !Object.hasOwn(response, "result"), {
  message: "JSON-RPC error response must omit result"
});
var JsonRpcResponseSchema = external_exports.union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema
]);
var ArtifactOpenResultSchema = external_exports.object({
  stream_id: nonNegativeIntSchema
}).catchall(external_exports.unknown());
var snapshotSectionSchema = createJsonValueSchema(SNAPSHOT_SECTION_MAX_BYTES);
var SnapshotGetResultSchema = external_exports.object({
  as_of_seq: nonNegativeIntSchema,
  stream_epoch: nonNegativeIntSchema.optional(),
  views: external_exports.array(external_exports.object({
    name: idSchema,
    section: snapshotSectionSchema
  }).catchall(external_exports.unknown())).max(32).optional(),
  sections: external_exports.record(idSchema, snapshotSectionSchema).optional(),
  nextCursor: external_exports.string().min(1).max(256).nullable().optional()
}).catchall(external_exports.unknown()).refine((result) => result.views !== void 0 || result.sections !== void 0, {
  message: "snapshot result must include views or sections"
});
var FrameHeaderSchema = external_exports.discriminatedUnion("channel", [
  external_exports.object({
    channel: external_exports.literal(JSON_RPC_CHANNEL),
    length: integerUnits({ max: JSON_IPC_MAX_BYTES })
  }).strict(),
  external_exports.object({
    channel: external_exports.literal(BINARY_STREAM_CHANNEL),
    length: integerUnits({ max: BINARY_CHUNK_BYTES }),
    stream_id: integerUnits({ max: 4294967295 })
  }).strict()
]);

// ../../packages/shared-contracts/dist/vocabularies/closed-enum.js
function zodEnumOf(values) {
  if (values.length === 0) {
    throw new Error("A closed vocabulary needs at least one value");
  }
  return external_exports.enum(values);
}
function isOneOf(values) {
  const allowed = new Set(values);
  return (value) => typeof value === "string" && allowed.has(value);
}

// ../../packages/shared-contracts/dist/vocabularies/lookups.js
var NODE_KINDS = [
  { kind: "decision", isRequirement: false },
  { kind: "spec_item", isRequirement: true },
  { kind: "edge_case", isRequirement: true },
  { kind: "rule", isRequirement: true },
  { kind: "journey", isRequirement: true },
  { kind: "contract", isRequirement: false },
  { kind: "arch_node", isRequirement: false },
  { kind: "research_fact", isRequirement: false },
  { kind: "plan", isRequirement: false },
  { kind: "feature", isRequirement: false },
  { kind: "task", isRequirement: false },
  { kind: "check", isRequirement: false },
  { kind: "waiver", isRequirement: false },
  { kind: "ccr", isRequirement: false },
  { kind: "source", isRequirement: false },
  { kind: "asset", isRequirement: false },
  { kind: "comment", isRequirement: false }
];
var EDGE_TYPES = [
  { type: "implements", invalidates: true },
  { type: "verifies", invalidates: true },
  { type: "consumes_contract", invalidates: true },
  { type: "produces_contract", invalidates: true },
  { type: "obeys", invalidates: true },
  { type: "handles_edge_case", invalidates: true },
  { type: "derived_from", invalidates: true },
  { type: "depends_on", invalidates: true },
  { type: "waives", invalidates: true },
  { type: "belongs_to", invalidates: false },
  { type: "documents", invalidates: false },
  { type: "cites", invalidates: false },
  { type: "comments_on", invalidates: false },
  { type: "supersedes", invalidates: false }
];
var TASK_STATES = [
  { state: "DRAFTED", claimable: false, done: false, terminal: false },
  { state: "READY", claimable: true, done: false, terminal: false },
  { state: "LEASED", claimable: false, done: false, terminal: false },
  { state: "CODING", claimable: false, done: false, terminal: false },
  { state: "STATIC_AUDIT", claimable: false, done: false, terminal: false },
  { state: "CLEAN_VERIFY", claimable: false, done: false, terminal: false },
  { state: "ACCEPTED", claimable: false, done: true, terminal: false },
  { state: "MERGED_TO_FEATURE", claimable: false, done: true, terminal: true },
  { state: "WAITING_INPUT", claimable: false, done: false, terminal: false },
  { state: "PARKED", claimable: false, done: false, terminal: false },
  { state: "ESCALATED", claimable: false, done: false, terminal: false },
  { state: "EXHAUSTED", claimable: false, done: false, terminal: false },
  { state: "HUMAN_OWNED", claimable: false, done: false, terminal: false },
  { state: "SUPERSEDED", claimable: false, done: false, terminal: true },
  { state: "CANCELLED", claimable: false, done: false, terminal: true }
];
var FEATURE_STATES = [
  { state: "PLANNED", terminal: false },
  { state: "JIT_READY", terminal: false },
  { state: "IN_WAVE", terminal: false },
  { state: "LEAVES_MERGED", terminal: false },
  { state: "WIRED", terminal: false },
  { state: "JOURNEY_PASSED", terminal: false },
  { state: "QUEUED_FOR_MERGE", terminal: false },
  { state: "MERGED", terminal: false },
  { state: "DONE", terminal: true },
  { state: "BLOCKED", terminal: false },
  { state: "REOPENED", terminal: false },
  { state: "DEFERRED", terminal: false },
  { state: "ABANDONED", terminal: true }
];
var PROJECT_STATES = [
  "DISCOVERY",
  "SPEC_COMPLETE",
  "UPFRONT_DOCS",
  "PREVIEW",
  "PHASE0",
  "WAVES",
  "COMPLETION",
  "READY_TO_LAND",
  "LANDED",
  "SHIPPING"
];
var CHANGE_CLASSES = [
  "cosmetic",
  "clarifying",
  "compatible",
  "breaking",
  "created",
  "retired"
];
var HOLD_REASONS = [
  "user_pause",
  "requirement_change",
  "budget",
  "ccr",
  "governor"
];
var INBOX_KINDS = [
  "question",
  "secret",
  "human_step",
  "approval",
  "conflict",
  "fyi"
];
var EFFECT_STATES2 = [
  "intended",
  "approved",
  "sent",
  "confirmed",
  "failed",
  "unknown"
];
var RETENTION_CLASSES = ["evidence", "diagnostic", "ephemeral", "asset"];
var PRIORITY_CLASSES = ["interactive", "foreground", "background", "batch"];
var nodeKindNames = NODE_KINDS.map((row) => row.kind);
var edgeTypeNames = EDGE_TYPES.map((row) => row.type);
var taskStateNames = TASK_STATES.map((row) => row.state);
var featureStateNames = FEATURE_STATES.map((row) => row.state);
var NodeKindSchema = zodEnumOf(nodeKindNames);
var EdgeTypeSchema = zodEnumOf(edgeTypeNames);
var TaskStateSchema = zodEnumOf(taskStateNames);
var FeatureStateSchema = zodEnumOf(featureStateNames);
var ProjectStateSchema = external_exports.enum(PROJECT_STATES);
var ChangeClassSchema = external_exports.enum(CHANGE_CLASSES);
var HoldReasonSchema = external_exports.enum(HOLD_REASONS);
var InboxKindSchema = external_exports.enum(INBOX_KINDS);
var EffectStateSchema = external_exports.enum(EFFECT_STATES2);
var RetentionClassSchema = external_exports.enum(RETENTION_CLASSES);
var PriorityClassSchema = external_exports.enum(PRIORITY_CLASSES);
var isNodeKind = isOneOf(nodeKindNames);
var isEdgeType = isOneOf(edgeTypeNames);
var isTaskState = isOneOf(taskStateNames);
var isFeatureState = isOneOf(featureStateNames);
var isProjectState = isOneOf(PROJECT_STATES);
var isChangeClass = isOneOf(CHANGE_CLASSES);
var isHoldReason = isOneOf(HOLD_REASONS);
var isInboxKind = isOneOf(INBOX_KINDS);
var isEffectState = isOneOf(EFFECT_STATES2);
var isRetentionClass = isOneOf(RETENTION_CLASSES);
var isPriorityClass = isOneOf(PRIORITY_CLASSES);

// ../../packages/shared-contracts/dist/vocabularies/runtime.js
var NODE_STATUSES = ["draft", "active", "retired", "superseded"];
var NodeStatusSchema = external_exports.enum(NODE_STATUSES);
var isNodeStatus = isOneOf(NODE_STATUSES);
var TASK_HOLD_REASONS = [...HOLD_REASONS, "editor_overlap"];
var TaskHoldReasonSchema = external_exports.enum(TASK_HOLD_REASONS);
var isTaskHoldReason = isOneOf(TASK_HOLD_REASONS);
var PRESSURE_LEVELS = ["GREEN", "YELLOW", "ORANGE", "RED"];
var PressureLevelSchema = external_exports.enum(PRESSURE_LEVELS);
var isPressureLevel = isOneOf(PRESSURE_LEVELS);
var PROJECT_KINDS = [
  "web_saas",
  "web_static",
  "api_service",
  "cli_tool",
  "desktop_electron",
  "mobile_web"
];
var ProjectKindSchema = external_exports.enum(PROJECT_KINDS);
var isProjectKind = isOneOf(PROJECT_KINDS);
var WORKER_TIERS = ["Junior", "Mid", "Senior", "Principal"];
var WorkerTierSchema = external_exports.enum(WORKER_TIERS);
var isWorkerTier = isOneOf(WORKER_TIERS);
var CREW_PRESETS = ["Fastest", "Balanced", "Cheapest"];
var CrewPresetSchema = external_exports.enum(CREW_PRESETS);
var isCrewPreset = isOneOf(CREW_PRESETS);
var CREW_PRESET_ALIASES = {
  fastest: "Fastest",
  thorough: "Fastest",
  balanced: "Balanced",
  cheapest: "Cheapest",
  budget: "Cheapest"
};
function normalizeCrewPreset(value) {
  return CREW_PRESET_ALIASES[value.trim().toLowerCase()];
}

// ../../packages/shared-contracts/dist/packets/build-pipeline-rpc.js
var PlanGetParamsSchema = external_exports.object({
  project: idSchema.optional(),
  workItemId: idSchema.optional()
}).strict();
var PlanRetryParamsSchema = external_exports.object({
  project: idSchema.optional(),
  workItemId: idSchema.optional(),
  wait: external_exports.boolean().optional()
}).strict();
var PlanApproveStartParamsSchema = external_exports.object({
  project: idSchema.optional(),
  workItemId: idSchema.optional(),
  planId: idSchema.optional(),
  planEpoch: nonNegativeIntSchema.optional(),
  // Accepts planner/lower-case aliases (`balanced`, `budget`, `thorough`, ...) and normalizes them
  // to canonical `CREW_PRESETS` values, so a plan preview's own preset label can be sent straight back.
  preset: external_exports.preprocess((value) => typeof value === "string" ? normalizeCrewPreset(value) ?? value : value, CrewPresetSchema).optional(),
  explicitStartBuildClick: external_exports.boolean().default(true)
}).strict();
var BuildResumeParamsSchema = external_exports.object({
  project: idSchema.optional(),
  workItemId: idSchema.optional(),
  action: external_exports.enum(["Resume", "Stay Paused", "Review changes first"]).default("Resume"),
  resolvedActionIds: external_exports.array(idSchema).max(64).optional()
}).strict();
var ConnectionsRuntimeProbeParamsSchema = external_exports.object({
  project: idSchema.optional(),
  binaryPath: pathSchema.optional(),
  runtime: external_exports.enum(["opencode"]).optional()
}).strict();
var PlanFeatureSummarySchema = external_exports.object({
  id: idSchema,
  title: shortTextSchema,
  dependsOn: external_exports.array(idSchema)
}).strict();
var PlanTaskSummarySchema = external_exports.object({
  taskId: idSchema,
  featureId: idSchema,
  title: shortTextSchema,
  band: external_exports.enum(["phase0", "wave1"]),
  level: shortTextSchema,
  writeScope: external_exports.array(pathSchema),
  dependsOn: external_exports.array(idSchema),
  implementsRequirementIds: external_exports.array(idSchema),
  sliceSha256: shortTextSchema
}).strict();
var PlanSnapshotSectionSchema = external_exports.object({
  status: external_exports.enum(["idle", "running", "ready", "reopen_discovery", "rejected"]),
  planId: idSchema.nullable(),
  workItemId: idSchema.nullable(),
  projectKind: shortTextSchema.nullable(),
  approved: external_exports.boolean(),
  approvedAt: nonNegativeIntSchema.nullable(),
  stage: shortTextSchema,
  features: external_exports.array(PlanFeatureSummarySchema),
  tasks: external_exports.array(PlanTaskSummarySchema),
  traceabilityPassed: external_exports.boolean().nullable(),
  exportedFiles: external_exports.array(pathSchema),
  error: noteSchema.nullable(),
  updatedAt: nonNegativeIntSchema.nullable(),
  failurePacketPath: pathSchema.nullable().optional(),
  /** Set only when planning stopped on warnings the owner may accept. */
  acceptWarnings: external_exports.array(noteSchema).optional()
}).strict();
var PlanPreviewSnapshotSectionSchema = external_exports.object({
  available: external_exports.boolean(),
  approved: external_exports.boolean(),
  waitingForExplicitStart: external_exports.boolean(),
  isFirstBuild: external_exports.boolean(),
  message: noteSchema,
  preset: shortTextSchema.nullable(),
  peakWorkers: nonNegativeIntSchema.nullable(),
  plannedCostLabel: shortTextSchema.nullable(),
  projectedCostLabel: shortTextSchema.nullable().optional(),
  wallClockLabel: shortTextSchema.nullable(),
  criticalPathMinutes: nonNegativeIntSchema.nullable(),
  sequentialMinutes: nonNegativeIntSchema.nullable(),
  parallelSpeedupFactor: external_exports.number().nonnegative().nullable(),
  paperworkCapPercent: nonNegativeIntSchema.nullable(),
  estimatedCrewCounts: external_exports.record(shortTextSchema, nonNegativeIntSchema),
  taskCount: nonNegativeIntSchema,
  estimatedCostMicroUsd: shortTextSchema,
  preview: createJsonValueSchema(SNAPSHOT_SECTION_MAX_BYTES).nullable().optional()
}).strict();
var RuntimeProbeSummarySchema = external_exports.object({
  installed: external_exports.boolean(),
  version: shortTextSchema.nullable(),
  supportsAcp: external_exports.boolean(),
  trust: external_exports.enum(["conformance_verified", "disabled"]),
  status: external_exports.enum(["ready", "missing", "version_too_old", "non_compliant"]),
  compliant: external_exports.boolean(),
  gateReason: external_exports.enum(["ok", "missing", "below_minimum", "unknown_runtime"]),
  message: noteSchema
}).strict();
var RuntimeAuthSummarySchema = external_exports.object({
  signedIn: external_exports.boolean(),
  provider: shortTextSchema.nullable(),
  source: external_exports.enum(["injected", "none"])
}).strict();
var RuntimeSessionSummarySchema = external_exports.object({
  sessionId: idSchema,
  taskId: idSchema,
  attemptId: idSchema,
  mode: external_exports.enum(["wrapped", "stripped"]),
  status: shortTextSchema,
  pid: nonNegativeIntSchema
}).strict();
var RuntimeSnapshotSectionSchema = external_exports.object({
  // Every runtime the backend can pick. Reporting a foreign tool as "worker-loop" told people EF was coding itself.
  activeRuntime: external_exports.enum(["opencode", "codex", "copilot", "cursor", "claude-code", "gemini", "worker-loop", "none"]),
  fallbackActive: external_exports.boolean(),
  fallbackNotice: noteSchema.nullable(),
  binaryPath: pathSchema.nullable(),
  probe: RuntimeProbeSummarySchema.nullable(),
  auth: RuntimeAuthSummarySchema.nullable(),
  activeSessions: external_exports.array(RuntimeSessionSummarySchema),
  paused: external_exports.boolean(),
  stopped: external_exports.boolean(),
  lastProbedAt: nonNegativeIntSchema.nullable()
}).strict();
var SteeringHoldSummarySchema = external_exports.object({
  taskId: idSchema,
  reason: shortTextSchema,
  source: shortTextSchema,
  summary: noteSchema
}).strict();
var SteeringRouteSummarySchema = external_exports.object({
  messageId: idSchema,
  msgSeq: nonNegativeIntSchema,
  text: noteSchema,
  status: shortTextSchema,
  fastPath: external_exports.boolean(),
  intents: external_exports.array(shortTextSchema),
  targetIds: external_exports.array(idSchema),
  reply: noteSchema.nullable(),
  createdAt: nonNegativeIntSchema
}).strict();
var SteeringSnapshotSectionSchema = external_exports.object({
  activeHolds: external_exports.array(SteeringHoldSummarySchema),
  pendingClarifications: external_exports.array(createJsonValueSchema(65536)),
  recentRoutes: external_exports.array(SteeringRouteSummarySchema),
  pausedBySteering: external_exports.boolean(),
  stoppedBySteering: external_exports.boolean()
}).strict();
var WelcomeBackSnapshotSectionSchema = external_exports.object({
  showWelcome: external_exports.boolean(),
  blockedUntilResume: external_exports.boolean(),
  gatePhase: external_exports.enum(["OPEN", "REENTRY_AWAITING_RESUME", "REVIEWING_DRIFT", "STAY_PAUSED", "RESUMED"]),
  projectName: shortTextSchema,
  lastActiveLabel: shortTextSchema,
  whereWeLeftOff: external_exports.array(noteSchema),
  whatChanged: external_exports.array(noteSchema),
  readyLines: external_exports.array(noteSchema),
  folderMissing: external_exports.boolean(),
  interruptedTaskIds: external_exports.array(idSchema),
  activeBuildWork: external_exports.boolean(),
  resumedAt: nonNegativeIntSchema.nullable()
}).strict();

// ../../packages/shared-contracts/dist/packets/state-patch.js
var PATCH_SECTIONS = [
  "project",
  "plan",
  "planPreview",
  "board",
  "work",
  "runtime",
  "governor",
  "inbox",
  "models",
  "steering",
  "combination",
  "git",
  "xray"
];
var StatePatchSchema = external_exports.object({
  projectId: external_exports.string(),
  section: external_exports.enum(PATCH_SECTIONS),
  rev: external_exports.number().int().nonnegative(),
  value: external_exports.unknown()
});

// ../../packages/shared-contracts/dist/packets/needs.js
var NeedsQuestionSchema = external_exports.object({
  id: external_exports.string(),
  /** The number the owner types in `/answer <number>`. */
  number: external_exports.number().int(),
  kind: external_exports.string(),
  question: external_exports.string()
});
var NeedsPermissionSchema = external_exports.object({
  attemptId: external_exports.string(),
  taskId: external_exports.string(),
  requestId: external_exports.string(),
  tool: external_exports.string(),
  detail: external_exports.string().nullable(),
  requestedAt: external_exports.number()
});
var NeedsSectionSchema = external_exports.object({
  questions: external_exports.array(NeedsQuestionSchema),
  permissions: external_exports.array(NeedsPermissionSchema)
});
var GovernorSectionSchema = external_exports.object({
  level: external_exports.enum(["GREEN", "YELLOW", "ORANGE", "RED"]).nullable(),
  thinkingCap: external_exports.number().nullable(),
  executionCap: external_exports.number().nullable()
});

// ../../packages/shared-contracts/dist/packets/activity.js
var ACTIVITY_STAGES = [
  "discovery",
  "spec",
  "research",
  "architecture",
  "planning",
  "coding",
  "checking",
  "merging",
  "audit",
  "setup",
  "system"
];
var ACTIVITY_KINDS = ["step", "model", "file", "task", "check", "merge", "permission", "problem"];
var ACTIVITY_STATUSES = ["started", "done", "failed", "rejected", "waiting", "info"];
var ActivityItemSchema = external_exports.object({
  id: external_exports.number().int().positive(),
  at: external_exports.number(),
  stage: external_exports.enum(ACTIVITY_STAGES),
  kind: external_exports.enum(ACTIVITY_KINDS),
  status: external_exports.enum(ACTIVITY_STATUSES),
  text: external_exports.string(),
  reason: external_exports.string().optional(),
  taskId: external_exports.string().optional(),
  attempt: external_exports.number().int().optional(),
  step: external_exports.object({ index: external_exports.number().int(), total: external_exports.number().int() }).optional(),
  path: external_exports.string().optional(),
  model: external_exports.string().optional(),
  durationMs: external_exports.number().optional(),
  costMicroUsd: external_exports.number().optional(),
  /** Longer text behind "details". */
  detail: external_exports.string().optional(),
  /** A saved output (a check's), read in parts with `task.log`. */
  artifactId: external_exports.string().optional(),
  /** An event with no sentence yet: kept, but not listed. */
  hidden: external_exports.boolean().optional()
});

// ../../packages/shared-contracts/dist/prompts/blocked.js
var BlockedExitSchema = external_exports.object({
  blocked: external_exports.literal(true),
  reason: TextSchema,
  missing_ids: external_exports.array(IdSchema).optional()
}).strict();
function withHonestExit(success2) {
  return external_exports.union([BlockedExitSchema, success2]);
}

// ../../packages/shared-contracts/dist/prompts/text-bounds.js
var TURN_SUMMARIZER_MAX_TOKENS = 400;
var COCKPIT_EXPLAINER_MAX_SENTENCES = 2;
var COCKPIT_EXPLAINER_MAX_CHARS = 500;
function estimatePromptTokens(text2) {
  const trimmed = text2.trim();
  if (trimmed.length === 0)
    return 0;
  return Math.ceil(trimmed.length / 4);
}
function countSentences(text2) {
  const trimmed = text2.trim();
  if (trimmed.length === 0)
    return 0;
  const parts = trimmed.split(/(?<=[.!?])\s+/);
  let count2 = 0;
  for (const part of parts) {
    if (part.trim().length > 0)
      count2 += 1;
  }
  return count2;
}

// ../../packages/shared-contracts/dist/prompts/schemas/auxiliary.js
var EntailmentCheckerSuccessSchema = external_exports.object({
  verdict: external_exports.enum(["establishes", "contradicts", "leaves_open"]),
  reason: TextSchema
}).strict();
var EntailmentCheckerV1Schema = withHonestExit(EntailmentCheckerSuccessSchema);
var AskOwnerResponderSuccessSchema = external_exports.object({
  kind: external_exports.enum(["answer", "brief_fix", "dispute_upheld", "dispute_rejected", "escalate"]),
  text: TextSchema,
  changes: external_exports.array(external_exports.object({
    target_id: IdSchema,
    text: TextSchema
  }).strict())
}).strict().superRefine((value, ctx) => {
  const needsChange = value.kind === "brief_fix" || value.kind === "dispute_upheld";
  const forbidsChange = value.kind === "dispute_rejected" || value.kind === "escalate";
  if (needsChange && value.changes.length === 0) {
    addIssue(ctx, ["changes"], "this kind needs at least one change");
  }
  if (forbidsChange && value.changes.length > 0) {
    addIssue(ctx, ["changes"], "this kind does not carry changes");
  }
});
var AskOwnerResponderV1Schema = withHonestExit(AskOwnerResponderSuccessSchema);
var DocImportProposalSchema = external_exports.object({
  kind: external_exports.enum(["new_node", "update", "new_edge", "note"]),
  target_id: IdSchema.nullable(),
  node_type: external_exports.string().trim().min(1).nullable(),
  fields: external_exports.array(FieldPairSchema),
  text: VerbatimTextSchema,
  confidence: UnitIntervalSchema
}).strict().superRefine((proposal, ctx) => {
  if (proposal.kind === "new_node") {
    if (proposal.target_id !== null) {
      addIssue(ctx, ["target_id"], "a new node has no target yet");
    }
    if (proposal.node_type === null) {
      addIssue(ctx, ["node_type"], "a new node needs a node type");
    }
  }
  if ((proposal.kind === "update" || proposal.kind === "new_edge") && proposal.target_id === null) {
    addIssue(ctx, ["target_id"], "update and new_edge proposals name a target");
  }
  if (proposal.kind === "note" && proposal.node_type !== null) {
    addIssue(ctx, ["node_type"], "a note does not invent a node type");
  }
});
var DocImportSuccessSchema = external_exports.object({
  proposals: external_exports.array(DocImportProposalSchema)
}).strict();
var DocImportV1Schema = withHonestExit(DocImportSuccessSchema);
var IntakeStatementSchema = external_exports.object({
  text: VerbatimTextSchema,
  locator: LocatorSchema,
  kind: external_exports.enum(["decision", "requirement", "entity", "rule", "question"]),
  criterion_id: IdSchema.nullable(),
  value: external_exports.string().nullable()
}).strict().superRefine((statement, ctx) => {
  refineLocator(statement.locator, ctx, ["locator"]);
  if (statement.value !== null && statement.value.trim().length === 0) {
    addIssue(ctx, ["value"], "value must not be blank");
  }
});
var SuspiciousInstructionSchema = external_exports.object({
  text: VerbatimTextSchema,
  locator: LocatorSchema,
  reason: TextSchema
}).strict().superRefine((item, ctx) => {
  refineLocator(item.locator, ctx, ["locator"]);
});
var IntakeExtractorSuccessSchema = external_exports.object({
  statements: external_exports.array(IntakeStatementSchema),
  suspicious_instructions: external_exports.array(SuspiciousInstructionSchema)
}).strict();
var IntakeExtractorV1Schema = withHonestExit(IntakeExtractorSuccessSchema);
var LocatedTextSchema = external_exports.object({
  text: VerbatimTextSchema,
  locator: LocatorSchema
}).strict().superRefine((value, ctx) => {
  refineLocator(value.locator, ctx, ["locator"]);
});
var SYMPTOM_FIELDS = [
  "title",
  "observed",
  "expected",
  "steps",
  "environment",
  "frequency",
  "first_seen",
  "last_seen",
  "affected_users",
  "stack_frames"
];
var IssueTriageSuccessSchema = external_exports.object({
  title: LocatedTextSchema.nullable(),
  observed: LocatedTextSchema.nullable(),
  expected: LocatedTextSchema.nullable(),
  steps: LocatedTextSchema.nullable(),
  environment: LocatedTextSchema.nullable(),
  frequency: LocatedTextSchema.nullable(),
  first_seen: LocatedTextSchema.nullable(),
  last_seen: LocatedTextSchema.nullable(),
  affected_users: LocatedTextSchema.nullable(),
  stack_frames: external_exports.array(external_exports.object({
    text: VerbatimTextSchema,
    locator: LocatorSchema,
    file: external_exports.string().nullable(),
    line: PositiveIntSchema.nullable()
  }).strict().superRefine((frame, ctx) => {
    refineLocator(frame.locator, ctx, ["locator"]);
  })),
  missing: external_exports.array(external_exports.enum(SYMPTOM_FIELDS))
}).strict().superRefine((card, ctx) => {
  for (const name of SYMPTOM_FIELDS) {
    const present = name === "stack_frames" ? card.stack_frames.length > 0 : card[name] !== null;
    const listed = card.missing.includes(name);
    if (present && listed) {
      addIssue(ctx, ["missing"], `${name} is present and must not be listed as missing`);
    }
    if (!present && !listed) {
      addIssue(ctx, ["missing"], `${name} is absent and must be listed as missing`);
    }
  }
});
var IssueTriageV1Schema = withHonestExit(IssueTriageSuccessSchema);
var ModuleCardWriterSuccessSchema = external_exports.object({
  module: TextSchema,
  purpose: TextSchema,
  key_exports: external_exports.array(external_exports.object({
    name: IdSchema,
    signature: TextSchema,
    file: TextSchema,
    line: PositiveIntSchema
  }).strict()),
  reads: external_exports.array(TextSchema),
  writes: external_exports.array(TextSchema),
  side_effects: external_exports.array(TextSchema),
  tests: external_exports.array(TextSchema),
  confidence: external_exports.enum(["low", "medium", "high"])
}).strict();
var ModuleCardWriterV1Schema = withHonestExit(ModuleCardWriterSuccessSchema);
var MechanicalStepSchema = external_exports.object({
  tool: TextSchema,
  script: external_exports.string().trim().min(1).nullable(),
  codemod: external_exports.string().trim().min(1).nullable(),
  scope: TextSchema
}).strict().superRefine((step, ctx) => {
  const hasScript = step.script !== null;
  const hasCodemod = step.codemod !== null;
  if (hasScript === hasCodemod) {
    addIssue(ctx, ["script"], "a mechanical step sets exactly one of script or codemod");
  }
});
var SweepPlannerSuccessSchema = external_exports.object({
  mechanical_steps: external_exports.array(MechanicalStepSchema),
  batches: external_exports.array(external_exports.object({
    paths: external_exports.array(TextSchema).min(1),
    order: NonNegativeIntSchema,
    checks: external_exports.array(TextSchema)
  }).strict()),
  behavior_preserving: external_exports.boolean(),
  intended_changes: external_exports.array(TextSchema),
  persisted_names: external_exports.array(TextSchema)
}).strict().superRefine((plan, ctx) => {
  const orders = new Set(plan.batches.map((batch) => batch.order));
  if (orders.size !== plan.batches.length) {
    addIssue(ctx, ["batches"], "batch order values must be unique");
  }
  if (!plan.behavior_preserving && plan.intended_changes.length === 0) {
    addIssue(ctx, ["intended_changes"], "name the behavior changes that are intended");
  }
});
var SweepPlannerV1Schema = withHonestExit(SweepPlannerSuccessSchema);
var SweepWorkerSuccessSchema = external_exports.object({
  submit_batch: external_exports.array(external_exports.object({
    id: IdSchema,
    mark: external_exports.enum(["fixed", "kept", "blocked"]),
    reason: external_exports.string().trim().min(1).nullable()
  }).strict().superRefine((item, ctx) => {
    if (item.mark === "fixed" && item.reason !== null) {
      addIssue(ctx, ["reason"], "a fixed item does not need a reason");
    }
    if ((item.mark === "kept" || item.mark === "blocked") && item.reason === null) {
      addIssue(ctx, ["reason"], "kept and blocked items require a reason");
    }
  }))
}).strict();
var SweepWorkerV1Schema = withHonestExit(SweepWorkerSuccessSchema);
var VisualSteerSuccessSchema = external_exports.object({
  target: external_exports.object({
    kind: external_exports.enum(["style", "copy", "layout", "behavior"]),
    node_id: IdSchema,
    file: TextSchema,
    component: TextSchema
  }).strict(),
  intent: TextSchema,
  needs_question: external_exports.boolean(),
  conflict: external_exports.string().trim().min(1).nullable()
}).strict();
var VisualSteerV1Schema = withHonestExit(VisualSteerSuccessSchema);
var TasteReviewerSuccessSchema = external_exports.object({
  advisory: external_exports.literal(true),
  findings: external_exports.array(external_exports.object({
    screen: TextSchema,
    region: TextSchema,
    kind: external_exports.enum(["spacing", "alignment", "hierarchy", "color", "consistency"]),
    severity: external_exports.enum(["low", "medium", "high"]),
    suggestion: TextSchema
  }).strict())
}).strict();
var TasteReviewerV1Schema = withHonestExit(TasteReviewerSuccessSchema);
var TurnSummarizerSuccessSchema = external_exports.object({
  progress_note: external_exports.string().trim().min(1).superRefine((value, ctx) => {
    if (estimatePromptTokens(value) > TURN_SUMMARIZER_MAX_TOKENS) {
      addIssue(ctx, [], `progress_note exceeds ${String(TURN_SUMMARIZER_MAX_TOKENS)} tokens`);
    }
  })
}).strict();
var TurnSummarizerV1Schema = withHonestExit(TurnSummarizerSuccessSchema);
var CockpitExplainerSuccessSchema = external_exports.object({
  text: external_exports.string().trim().min(1).max(COCKPIT_EXPLAINER_MAX_CHARS).superRefine((value, ctx) => {
    if (countSentences(value) > COCKPIT_EXPLAINER_MAX_SENTENCES) {
      addIssue(ctx, [], `cockpit explainer allows at most ${String(COCKPIT_EXPLAINER_MAX_SENTENCES)} sentences`);
    }
  })
}).strict();
var CockpitExplainerV1Schema = withHonestExit(CockpitExplainerSuccessSchema);

// ../../packages/shared-contracts/dist/prompts/schemas/discovery.js
var OpeningClaimSchema = external_exports.object({
  criterion: IdSchema,
  kind: external_exports.enum(["value", "recommendation_request", "delegation"]),
  value: external_exports.string().nullable(),
  evidence: external_exports.array(TurnEvidenceSchema).min(1)
}).strict().superRefine((claim, ctx) => {
  if (claim.value !== null && claim.value.trim().length === 0) {
    addIssue(ctx, ["value"], "value must not be blank");
  }
});
var OpeningRubricSchema = external_exports.object({
  rubric: OpeningRubricIdSchema,
  covered: external_exports.array(IdSchema),
  claims: external_exports.array(OpeningClaimSchema),
  smallest_gap: external_exports.string().trim().min(1).nullable()
}).strict();
var OpeningDomainSchema = external_exports.object({
  pack: IdSchema,
  evidence: external_exports.array(TurnEvidenceSchema),
  certain: external_exports.boolean()
}).strict().superRefine((domain, ctx) => {
  if (domain.certain && domain.evidence.length === 0) {
    addIssue(ctx, ["evidence"], "a certain domain needs evidence");
  }
});
var OpeningReviewSuccessSchema = external_exports.object({
  rubrics: external_exports.array(OpeningRubricSchema),
  follow_up: external_exports.object({
    rubric: OpeningRubricIdSchema,
    question: TextSchema
  }).strict().nullable(),
  domains: external_exports.array(OpeningDomainSchema)
}).strict().superRefine((value, ctx) => {
  if (value.rubrics.length === 0 && value.follow_up === null && value.domains.length === 0) {
    addIssue(ctx, ["rubrics"], "opening review needs rubrics, a follow-up, or domains");
  }
});
var OpeningReviewV1Schema = withHonestExit(OpeningReviewSuccessSchema);
var DelegationSchema = external_exports.object({
  scope: TextSchema,
  limits: external_exports.array(TextSchema),
  turn: IdSchema
}).strict();
var ConflictSpanSchema = external_exports.object({
  evidence: TurnEvidenceSchema
}).strict();
var BatchResolveSuccessSchema = external_exports.object({
  criterion: IdSchema,
  question: IdSchema,
  status: external_exports.enum(["settled", "partial", "missing", "conflict"]),
  basis: DiscoverySettledBasisSchema.nullable(),
  value: external_exports.string().nullable(),
  evidence: external_exports.array(TurnEvidenceSchema),
  rule: external_exports.string().trim().min(1).nullable(),
  premises: external_exports.array(IdSchema),
  delegation: DelegationSchema.nullable(),
  conflict: external_exports.array(ConflictSpanSchema).nullable(),
  missing_detail: external_exports.string().trim().min(1).nullable(),
  // BUG-035: the model sometimes echoes a question text. Optional and ignored; the parser in packages/discovery accepts it too.
  question_text: external_exports.string().nullable().optional()
}).strict().superRefine((value, ctx) => {
  if (value.status === "settled" && value.basis === null) {
    addIssue(ctx, ["basis"], "basis is required when status is settled");
  }
  if (value.status !== "settled" && value.basis !== null) {
    addIssue(ctx, ["basis"], "basis is set only when status is settled");
  }
  if (value.status === "settled" && value.value === null) {
    addIssue(ctx, ["value"], "a settled criterion needs a value");
  }
  if (value.value !== null && value.value.trim().length === 0) {
    addIssue(ctx, ["value"], "value must not be blank");
  }
  if ((value.status === "missing" || value.status === "conflict") && value.value !== null) {
    addIssue(ctx, ["value"], "missing and conflict criteria have a null value");
  }
  if (value.basis === "delegated" && value.delegation === null) {
    addIssue(ctx, ["delegation"], "delegated basis requires delegation scope and limits");
  }
  if (value.basis !== "delegated" && value.delegation !== null) {
    addIssue(ctx, ["delegation"], "delegation is set only for basis delegated");
  }
  if (value.basis === "derived" && (value.rule === null || value.premises.length === 0)) {
    addIssue(ctx, ["rule"], "derived basis requires an allowlisted rule and premises");
  }
  if (value.basis !== "derived" && value.rule !== null) {
    addIssue(ctx, ["rule"], "rule is set only for basis derived");
  }
  if (value.basis !== "derived" && value.premises.length > 0) {
    addIssue(ctx, ["premises"], "premises are set only for basis derived");
  }
  if ((value.basis === "explicit" || value.basis === "derived") && value.evidence.length === 0) {
    addIssue(ctx, ["evidence"], "explicit and derived values cite a quote");
  }
  if (value.status === "conflict" && (value.conflict === null || value.conflict.length < 2)) {
    addIssue(ctx, ["conflict"], "conflict status requires at least two supporting spans");
  }
  if (value.status !== "conflict" && value.conflict !== null) {
    addIssue(ctx, ["conflict"], "conflict spans are set only when status is conflict");
  }
});
var BatchResolveV1Schema = withHonestExit(BatchResolveSuccessSchema);
var ClarifyOptionSchema = external_exports.object({
  id: IdSchema,
  label: TextSchema,
  recommended: external_exports.boolean()
}).strict();
var ClarifySuccessSchema = external_exports.object({
  question_id: IdSchema,
  criterion: IdSchema,
  text: TextSchema,
  options: external_exports.array(ClarifyOptionSchema),
  free_text: external_exports.boolean()
}).strict().superRefine((value, ctx) => {
  if (!value.free_text && value.options.length === 0) {
    addIssue(ctx, ["options"], "a question without free text needs at least one option");
  }
});
var ClarifyV1Schema = withHonestExit(ClarifySuccessSchema);

// ../../packages/shared-contracts/dist/prompts/schemas/execution.js
var CANDIDATE_NOTE_MAX_CHARS = 2e3;
var DependencyIntentSchema2 = external_exports.union([
  external_exports.object({
    package: TextSchema,
    version: TextSchema,
    reason: TextSchema
  }).strict(),
  external_exports.object({
    name: TextSchema,
    range: external_exports.string().nullable(),
    reason: TextSchema
  }).strict()
]);
var MigrationIntentSchema2 = external_exports.union([
  external_exports.object({
    table: IdSchema,
    change: external_exports.object({
      add_column: external_exports.object({
        name: IdSchema,
        type: TextSchema,
        nullable: external_exports.boolean()
      }).strict()
    }).strict(),
    reason: TextSchema
  }).strict(),
  external_exports.object({
    id: IdSchema,
    text: TextSchema
  }).strict()
]);
var WiringNeedSchema2 = external_exports.union([
  external_exports.object({
    kind: external_exports.literal("route"),
    path: TextSchema,
    component: IdSchema
  }).strict(),
  external_exports.object({
    kind: external_exports.literal("barrel"),
    module: TextSchema,
    export_name: IdSchema
  }).strict(),
  external_exports.object({
    kind: external_exports.literal("lockfile"),
    package: TextSchema
  }).strict(),
  external_exports.object({
    kind: external_exports.literal("schema_index"),
    name: IdSchema
  }).strict(),
  external_exports.object({
    kind: external_exports.enum(["route", "page", "export", "migration", "env", "component"]),
    path: TextSchema,
    component: external_exports.string().nullable()
  }).strict()
]);
var LeafWorkerSuccessSchema = external_exports.object({
  schema: external_exports.literal("candidate@1"),
  task: IdSchema,
  attempt: NonNegativeIntSchema,
  epoch: NonNegativeIntSchema,
  commit: TextSchema,
  changed_paths: external_exports.array(TextSchema),
  dependency_intents: external_exports.array(DependencyIntentSchema2),
  migration_intents: external_exports.array(MigrationIntentSchema2).default([]),
  wiring_needs: external_exports.array(WiringNeedSchema2),
  local_checks: external_exports.array(external_exports.object({
    cmd: TextSchema,
    exit: external_exports.number().int()
  }).strict()),
  note: external_exports.string().max(CANDIDATE_NOTE_MAX_CHARS)
}).strict();
var LeafWorkerV1Schema = withHonestExit(LeafWorkerSuccessSchema);
var EXPECTATION_KEY = /expected|expectation|oracle|assertion/i;
function rejectExpectationKeys(value, ctx, path17) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      rejectExpectationKeys(item, ctx, [...path17, index]);
    });
    return;
  }
  if (typeof value !== "object" || value === null)
    return;
  for (const [key, child] of Object.entries(value)) {
    if (EXPECTATION_KEY.test(key)) {
      addIssue(ctx, [...path17, key], "blind-binder output cannot carry expected values");
    }
    rejectExpectationKeys(child, ctx, [...path17, key]);
  }
}
var BlindBinderSuccessSchema = external_exports.object({
  entry_used: TextSchema,
  observations_schema: external_exports.object({
    fields: external_exports.array(external_exports.object({
      name: IdSchema,
      type: TextSchema
    }).strict())
  }).strict()
}).strict().superRefine((value, ctx) => {
  value.observations_schema.fields.forEach((field, index) => {
    if (EXPECTATION_KEY.test(field.name)) {
      addIssue(ctx, ["observations_schema", "fields", index, "name"], "observation fields cannot name expected values");
    }
  });
  rejectExpectationKeys(value, ctx, []);
});
var BlindBinderV1Schema = withHonestExit(BlindBinderSuccessSchema);
var ReviewerSuccessSchema = external_exports.object({
  findings: external_exports.array(external_exports.object({
    kind: external_exports.enum(["special_casing", "weakened_logic", "missing_rule", "unsafe"]),
    location: TextSchema,
    explanation: TextSchema
  }).strict()),
  verdict: external_exports.enum(["ok", "concerns"])
}).strict().superRefine((value, ctx) => {
  if (value.verdict === "ok" && value.findings.length > 0) {
    addIssue(ctx, ["verdict"], "verdict ok requires an empty findings list");
  }
  if (value.verdict === "concerns" && value.findings.length === 0) {
    addIssue(ctx, ["verdict"], "verdict concerns requires at least one finding");
  }
});
var ReviewerV1Schema = withHonestExit(ReviewerSuccessSchema);
var FeatureIntegratorSuccessSchema = external_exports.object({
  resolved_conflicts: external_exports.array(external_exports.object({
    path: TextSchema,
    summary: TextSchema
  }).strict()),
  wiring_done: external_exports.array(IdSchema),
  rerun_checks: external_exports.array(IdSchema)
}).strict();
var FeatureIntegratorV1Schema = withHonestExit(FeatureIntegratorSuccessSchema);
var ProjectIntegratorSuccessSchema = external_exports.object({
  migrations_order: external_exports.array(IdSchema),
  ccr_decisions: external_exports.array(external_exports.object({
    id: IdSchema,
    class: external_exports.enum(["additive", "breaking"]),
    decision: external_exports.enum(["approve", "revise"])
  }).strict().superRefine((row, ctx) => {
    if (row.class === "additive" && row.decision !== "approve") {
      addIssue(ctx, ["decision"], "additive change requests are approved");
    }
    if (row.class === "breaking" && row.decision !== "revise") {
      addIssue(ctx, ["decision"], "breaking change requests are sent to revision");
    }
  })),
  rerun_suites: external_exports.array(IdSchema)
}).strict();
var ProjectIntegratorV1Schema = withHonestExit(ProjectIntegratorSuccessSchema);
var LocatedFindingSchema = external_exports.object({
  requirement: IdSchema,
  location: TextSchema,
  detail: TextSchema
}).strict();
var FinalProjectAuditorSuccessSchema = external_exports.object({
  missing: external_exports.array(LocatedFindingSchema),
  stubbed: external_exports.array(LocatedFindingSchema),
  unhandled_edge_cases: external_exports.array(LocatedFindingSchema),
  weak_checks: external_exports.array(external_exports.object({
    check: IdSchema,
    requirement: IdSchema,
    why: TextSchema
  }).strict()),
  verdict: external_exports.enum(["complete", "incomplete"])
}).strict().superRefine((value, ctx) => {
  const nonempty = value.missing.length > 0 || value.stubbed.length > 0 || value.unhandled_edge_cases.length > 0 || value.weak_checks.length > 0;
  if (value.verdict === "complete" && nonempty) {
    addIssue(ctx, ["verdict"], "verdict complete is valid only when missing, stubbed, unhandled_edge_cases, and weak_checks are all empty");
  }
});
var FinalProjectAuditorV1Schema = withHonestExit(FinalProjectAuditorSuccessSchema);
var ExperimentSchema = external_exports.object({
  outcome: external_exports.literal("experiment"),
  hypothesis: TextSchema,
  experiment: TextSchema,
  expected_if_true: TextSchema,
  expected_if_false: TextSchema
}).strict();
var RootCauseSchema = external_exports.object({
  outcome: external_exports.literal("root_cause"),
  root_cause: TextSchema,
  evidence: external_exports.array(TextSchema).min(1),
  minimal_change: TextSchema
}).strict();
var InvestigatorOutcomeSchema = external_exports.discriminatedUnion("outcome", [
  ExperimentSchema,
  RootCauseSchema
]);
function tagInvestigatorOutcome(input2) {
  if (typeof input2 !== "object" || input2 === null || Array.isArray(input2))
    return input2;
  const record = input2;
  if ("blocked" in record || "outcome" in record)
    return input2;
  if ("hypothesis" in record && !("root_cause" in record)) {
    return { ...record, outcome: "experiment" };
  }
  if ("root_cause" in record && !("hypothesis" in record)) {
    return { ...record, outcome: "root_cause" };
  }
  return input2;
}
var InvestigatorV1Schema = external_exports.preprocess(tagInvestigatorOutcome, withHonestExit(InvestigatorOutcomeSchema));
var CiTriageSuccessSchema = external_exports.object({
  class: external_exports.enum(["platform", "missing_secret", "flaky", "regression", "infrastructure"]),
  evidence_lines: external_exports.array(TextSchema).min(1),
  suggested_owner: TextSchema
}).strict();
var CiTriageV1Schema = withHonestExit(CiTriageSuccessSchema);

// ../../packages/shared-contracts/dist/prompts/schemas/planning.js
var ResearchClaimSchema = external_exports.object({
  id: IdSchema,
  text: TextSchema,
  source: external_exports.object({
    url: HttpUrlSchema,
    fetched: IsoDateSchema,
    quote: ResearchQuoteSchema
  }).strict(),
  confidence: external_exports.enum(["low", "medium", "high"])
}).strict();
var ResearchNoteSchema = external_exports.object({
  id: IdSchema,
  text: TextSchema
}).strict();
var FeatureResearcherSuccessSchema = external_exports.object({
  id: IdSchema,
  topic: TextSchema,
  claims: external_exports.array(ResearchClaimSchema),
  constraints: external_exports.array(ResearchNoteSchema),
  edge_cases: external_exports.array(ResearchNoteSchema),
  failure_modes: external_exports.array(ResearchNoteSchema),
  open_contradictions: external_exports.array(ResearchNoteSchema)
}).strict();
var FeatureResearcherV1Schema = withHonestExit(FeatureResearcherSuccessSchema);
var SystemArchitectSuccessSchema = external_exports.object({
  components: external_exports.array(external_exports.object({
    id: IdSchema,
    name: TextSchema,
    boundary: TextSchema
  }).strict()),
  entities: external_exports.array(external_exports.object({
    id: IdSchema,
    fields: external_exports.array(external_exports.object({
      name: IdSchema,
      type: TextSchema
    }).strict()),
    relations: external_exports.array(external_exports.object({
      target: IdSchema,
      kind: TextSchema
    }).strict()),
    owner: IdSchema
  }).strict()),
  contracts: external_exports.array(external_exports.object({
    id: IdSchema,
    producer: IdSchema,
    consumers: external_exports.array(IdSchema).min(1),
    schema: TextSchema
  }).strict()),
  rules: external_exports.array(external_exports.object({
    id: IdSchema,
    text: TextSchema,
    scope_predicate: ScopePredicateSchema,
    check_kind: TextSchema
  }).strict()),
  conventions: external_exports.array(TextSchema),
  env_manifest: external_exports.array(external_exports.object({
    name: IdSchema,
    required: external_exports.boolean(),
    description: TextSchema
  }).strict()),
  risks: external_exports.array(ResearchNoteSchema)
}).strict();
var SystemArchitectV1Schema = withHonestExit(SystemArchitectSuccessSchema);
var StateMachineSchema = external_exports.object({
  id: IdSchema,
  states: external_exports.array(IdSchema).min(1),
  initial: IdSchema,
  transitions: external_exports.array(external_exports.object({
    from: IdSchema,
    to: IdSchema,
    event: TextSchema
  }).strict())
}).strict().superRefine((machine, ctx) => {
  if (!machine.states.includes(machine.initial)) {
    addIssue(ctx, ["initial"], "initial state must be one of states");
  }
  machine.transitions.forEach((transition, index) => {
    if (!machine.states.includes(transition.from)) {
      addIssue(ctx, ["transitions", index, "from"], "transition leaves an unknown state");
    }
    if (!machine.states.includes(transition.to)) {
      addIssue(ctx, ["transitions", index, "to"], "transition enters an unknown state");
    }
  });
});
var HoistedRuleSchema = external_exports.object({
  id: IdSchema,
  text: TextSchema,
  classification: external_exports.enum(["local", "cross_cutting"]),
  reason: external_exports.string().trim().min(1).nullable(),
  scope_predicate: ScopePredicateSchema.nullable()
}).strict().superRefine((rule, ctx) => {
  if (rule.classification === "local") {
    if (rule.reason === null) {
      addIssue(ctx, ["reason"], "a local rule needs a reason");
    }
    if (rule.scope_predicate !== null) {
      addIssue(ctx, ["scope_predicate"], "a local rule does not take a cross-cutting scope");
    }
  }
  if (rule.classification === "cross_cutting") {
    if (rule.scope_predicate === null) {
      addIssue(ctx, ["scope_predicate"], "a cross-cutting rule needs a scope predicate");
    }
    if (rule.reason !== null) {
      addIssue(ctx, ["reason"], "a cross-cutting rule is hoisted without a local reason");
    }
  }
});
var FeatureArchitectSuccessSchema = external_exports.object({
  flows: external_exports.array(external_exports.object({
    id: IdSchema,
    steps: external_exports.array(TextSchema).min(1)
  }).strict()),
  screens: external_exports.array(ScreenSpecSchema),
  state_machines: external_exports.array(StateMachineSchema),
  internal_contracts: external_exports.array(external_exports.object({
    id: IdSchema,
    producer: IdSchema,
    consumers: external_exports.array(IdSchema).min(1)
  }).strict()),
  handling: external_exports.array(external_exports.object({
    spec_item_or_edge_case: IdSchema,
    node_id: IdSchema
  }).strict()),
  hoisted_rules: external_exports.array(HoistedRuleSchema)
}).strict();
var FeatureArchitectV1Schema = withHonestExit(FeatureArchitectSuccessSchema);
var MasterPlannerSuccessSchema = external_exports.object({
  phase0: external_exports.array(external_exports.object({
    id: IdSchema,
    commands: external_exports.array(TextSchema).min(1),
    files: external_exports.array(TextSchema),
    versions: external_exports.array(TextSchema),
    expected_outputs: external_exports.array(TextSchema).min(1)
  }).strict()),
  waves: external_exports.array(external_exports.object({
    features: external_exports.array(IdSchema).min(1),
    depends_on: external_exports.array(IdSchema)
  }).strict()),
  estimates: external_exports.array(external_exports.object({
    id: IdSchema,
    low: NonNegativeIntSchema,
    high: NonNegativeIntSchema,
    unit: external_exports.enum(["hours", "usd_micro"])
  }).strict().superRefine((estimate, ctx) => {
    if (estimate.high < estimate.low) {
      addIssue(ctx, ["high"], "high must be greater than or equal to low");
    }
  })),
  paperwork_projection: external_exports.object({
    ppm: external_exports.number().int().nonnegative().max(1e6),
    note: TextSchema
  }).strict()
}).strict();
var MasterPlannerV1Schema = withHonestExit(MasterPlannerSuccessSchema);
var FeatureCheckSchema = external_exports.object({
  id: IdSchema,
  kind: TextSchema,
  requirement_ids: external_exports.array(IdSchema).min(1),
  visibility: external_exports.enum(["visible", "held_back"]),
  example: TextSchema
}).strict();
var FeaturePlannerSuccessSchema = external_exports.object({
  tasks: external_exports.array(external_exports.object({
    id: IdSchema,
    goal: TextSchema,
    write_scope: external_exports.array(TextSchema).min(1),
    touches: external_exports.array(TouchesTagSchema),
    requirements: external_exports.array(IdSchema).min(1),
    depends_on: external_exports.array(IdSchema),
    level: external_exports.enum(["Junior", "Mid", "Senior", "Manager"]),
    checks: external_exports.array(FeatureCheckSchema).min(1)
  }).strict()),
  wiring_tasks: external_exports.array(external_exports.object({
    id: IdSchema,
    goal: TextSchema,
    write_scope: external_exports.array(TextSchema).min(1)
  }).strict()),
  journey_check: external_exports.object({
    id: IdSchema,
    example: TextSchema
  }).strict()
}).strict();
var FeaturePlannerV1Schema = withHonestExit(FeaturePlannerSuccessSchema);
var OracleAuthorSuccessSchema = external_exports.object({
  held_back: external_exports.array(external_exports.object({
    check_id: IdSchema,
    requirement_ids: external_exports.array(IdSchema).min(1),
    input: TextSchema,
    expected: TextSchema,
    rule_id: IdSchema
  }).strict()),
  rubrics: external_exports.array(external_exports.object({
    check_id: IdSchema,
    criteria: external_exports.array(TextSchema).min(1),
    threshold: external_exports.number().min(0).max(1)
  }).strict())
}).strict();
var OracleAuthorV1Schema = withHonestExit(OracleAuthorSuccessSchema);
var TriageDispositionSchema = external_exports.enum([
  "keep_verified",
  "keep_with_defects",
  "partial_complete",
  "replace_rebuild",
  "net_new"
]);
var VisionReconcilerSuccessSchema = external_exports.object({
  reconciled_areas: external_exports.array(external_exports.object({
    area_id: IdSchema,
    disposition: TriageDispositionSchema,
    fulfillment: external_exports.enum(["fulfilled", "partial", "missing", "broken"]),
    rationale: TextSchema,
    affected_paths: external_exports.array(TextSchema)
  }).strict()),
  work_items: external_exports.array(external_exports.object({
    id: IdSchema,
    title: TextSchema,
    kind: external_exports.enum(["bug_fix", "performance_fix", "new_feature", "flow_change", "sweep"]),
    disposition: TriageDispositionSchema,
    target_area_ids: external_exports.array(IdSchema),
    focus_paths: external_exports.array(TextSchema),
    summary: TextSchema
  }).strict()),
  capability_gaps: external_exports.array(external_exports.object({
    id: IdSchema,
    title: TextSchema,
    severity: external_exports.enum(["low", "medium", "high"]),
    summary: TextSchema,
    recommended_phase0: external_exports.boolean()
  }).strict())
}).strict();
var VisionReconcilerV1Schema = withHonestExit(VisionReconcilerSuccessSchema);
var CapabilityClustererSuccessSchema = external_exports.object({
  clusters: external_exports.array(external_exports.object({
    area_id: IdSchema,
    name: TextSchema,
    paths: external_exports.array(TextSchema).min(1),
    summary: TextSchema,
    health: external_exports.enum(["healthy", "degraded", "broken", "unknown"])
  }).strict())
}).strict();
var CapabilityClustererV1Schema = withHonestExit(CapabilityClustererSuccessSchema);

// ../../packages/shared-contracts/dist/prompts/schemas/steering.js
var ROUTER_INTENTS = [
  "question",
  "change",
  "correct_evidence",
  "add",
  "remove",
  "explain_impact",
  "new_feature",
  "control"
];
var RouterClauseSchema = external_exports.object({
  span: external_exports.object({
    start: NonNegativeIntSchema,
    end: PositiveIntSchema
  }).strict(),
  intent: external_exports.enum(ROUTER_INTENTS),
  target_id: IdSchema.nullable(),
  confidence: UnitIntervalSchema,
  needs_clarification: external_exports.boolean()
}).strict().superRefine((clause, ctx) => {
  if (clause.span.end <= clause.span.start) {
    addIssue(ctx, ["span", "end"], "end must be greater than start");
  }
  const needsTarget = clause.intent === "change" || clause.intent === "correct_evidence" || clause.intent === "remove";
  if (needsTarget && clause.target_id === null && !clause.needs_clarification) {
    addIssue(ctx, ["target_id"], "a mutating clause needs a target or needs_clarification");
  }
});
var RouterSuccessSchema = external_exports.object({
  clauses: external_exports.array(RouterClauseSchema)
}).strict();
var RouterV1Schema = withHonestExit(RouterSuccessSchema);
var SpecExpanderCellSchema = external_exports.object({
  cell_id: IdSchema,
  value: external_exports.string().trim().min(1).nullable(),
  basis: external_exports.enum(["proposed"]).nullable(),
  status: external_exports.enum(["asked"]).nullable(),
  ears_text: TextSchema,
  oracle_sketch: TextSchema,
  risk: external_exports.enum(["low", "medium", "high"]),
  premises: external_exports.array(IdSchema)
}).strict().superRefine((cell2, ctx) => {
  const proposed = cell2.basis === "proposed";
  const asked = cell2.status === "asked";
  if (proposed === asked) {
    addIssue(ctx, ["basis"], "set basis proposed or status asked, and never both");
  }
  if (proposed && cell2.value === null) {
    addIssue(ctx, ["value"], "a proposed cell needs a value");
  }
  if (asked && cell2.value !== null) {
    addIssue(ctx, ["value"], "an asked cell leaves the value unset");
  }
  if (!EARS_TEXT_PATTERN.test(cell2.ears_text)) {
    addIssue(ctx, ["ears_text"], "ears_text must be one EARS sentence");
  }
});
var SpecExpanderSuccessSchema = external_exports.object({
  cells: external_exports.array(SpecExpanderCellSchema)
}).strict();
var SpecExpanderV1Schema = withHonestExit(SpecExpanderSuccessSchema);
var ContradictionCheckSuccessSchema = external_exports.object({
  verdict: external_exports.enum(["conflict", "compatible", "unclear"]),
  explanation: TextSchema,
  minimal_change_suggestion: external_exports.string().trim().min(1).nullable()
}).strict();
var ContradictionCheckV1Schema = withHonestExit(ContradictionCheckSuccessSchema);

// ../../packages/shared-contracts/dist/combination/vocabulary.js
var SIZING_TIERS = ["S", "M", "L"];
var SizingTierSchema = external_exports.enum(SIZING_TIERS);
var COMBINATION_TRIGGER_MODES = [
  "post_wave_auto",
  "pre_release_gate",
  "brownfield_rescue",
  "manual_trigger",
  "resumed_handoff"
];
var CombinationTriggerModeSchema = external_exports.enum(COMBINATION_TRIGGER_MODES);
var COMBINATION_STATUSES = [
  "INVENTORY_SCANNING",
  "AST_AND_RADAR_SCANNING",
  "CHUNK_AUDITING",
  "CHECKPOINT_PAUSED",
  "BLOCKED_AUTHORITY_CONFLICT",
  "PLANNING_DAG",
  "VALIDATION_FAILED",
  "WAVE_EXECUTING",
  "HANDOFF_EXPORTED",
  "WAVE_GATE_VERIFYING",
  "WAVE_BLOCKED_ESCALATED",
  "PHASE9_LIVE_CERTIFYING",
  "READY_TO_LAND",
  "LANDED",
  "ABORTED"
];
var CombinationStatusSchema = external_exports.enum(COMBINATION_STATUSES);
var INVENTORY_CLASSIFICATIONS = [
  "already_merged",
  "active_unmerged",
  "dirty_delta_present",
  "superseded_empty",
  "baseline_only"
];
var InventoryClassificationSchema = external_exports.enum(INVENTORY_CLASSIFICATIONS);
var DIRTY_PATCH_CAPTURE_METHODS = [
  "git_diff_head_binary",
  "untracked_synthetic_bundle"
];
var DirtyPatchCaptureMethodSchema = external_exports.enum(DIRTY_PATCH_CAPTURE_METHODS);
var DIRTY_PATCH_APPLY_STATUSES = [
  "pending",
  "bound_to_task",
  "applied",
  "superseded_by_merge",
  "conflict_halted"
];
var DirtyPatchApplyStatusSchema = external_exports.enum(DIRTY_PATCH_APPLY_STATUSES);
var AUDIT_CHUNK_STATUSES = [
  "pending",
  "in_progress",
  "done",
  "failed"
];
var AuditChunkStatusSchema = external_exports.enum(AUDIT_CHUNK_STATUSES);
var FINDING_STATUSES = [
  "CONFIRMED",
  "UNVERIFIED",
  "BLOCKED",
  "DUPLICATE",
  "REJECTED",
  "RESOLVED"
];
var FindingStatusSchema = external_exports.enum(FINDING_STATUSES);
var FINDING_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW"
];
var FindingSeveritySchema = external_exports.enum(FINDING_SEVERITIES);
var FINDING_CATEGORIES = [
  "LOCAL_DEFECT",
  "INTEGRATION_SEAM",
  "CONTRACT_MISMATCH",
  "MISSING_WIRING",
  "SHARED_FILE_CONFLICT",
  "SCHEMA_MISMATCH",
  "ARCHITECTURE_VIOLATION",
  "SECURITY",
  "BUILD",
  "TEST_GAP"
];
var FindingCategorySchema = external_exports.enum(FINDING_CATEGORIES);
var COMBINATION_WAVE_STATUSES = [
  "pending",
  "executing",
  "gate_verifying",
  "passed",
  "failed"
];
var CombinationWaveStatusSchema = external_exports.enum(COMBINATION_WAVE_STATUSES);
var COMBINATION_RISK_ROUTES = ["pro", "std"];
var CombinationRiskRouteSchema = external_exports.enum(COMBINATION_RISK_ROUTES);
var COMBINATION_TASK_STATUSES = [
  "pending",
  "scouting",
  "executing",
  "done",
  "halted_stop",
  "blocked_escalated",
  "skipped"
];
var CombinationTaskStatusSchema = external_exports.enum(COMBINATION_TASK_STATUSES);
var COMBINATION_ACTOR_ROLES = [
  "integrator_worker",
  "prep_scout",
  "gate_auditor",
  "coordinator",
  "human_override"
];
var CombinationActorRoleSchema = external_exports.enum(COMBINATION_ACTOR_ROLES);
var COMBINATION_LOG_ENTRY_KINDS = [
  "task_complete",
  "patch_applied",
  "authority_override",
  "wave_gate",
  "reconcile_duplicate",
  "halt_stop",
  "cloud_handoff",
  "phase9_launch"
];
var CombinationLogEntryKindSchema = external_exports.enum(COMBINATION_LOG_ENTRY_KINDS);
var EXECUTION_OS_PLATFORMS = ["win32", "linux", "darwin"];
var ExecutionOsPlatformSchema = external_exports.enum(EXECUTION_OS_PLATFORMS);

// ../../packages/shared-contracts/dist/prompts/schemas/combination.js
var FileSymbolRefSchema = external_exports.object({
  path: external_exports.string().min(1),
  lineStart: external_exports.number().int().min(1),
  lineEnd: external_exports.number().int().min(1),
  symbol: external_exports.string().min(1)
}).strict();
var AuditFindingDraftSchema = external_exports.object({
  tempId: external_exports.string().regex(/^CAND-\d{3}$/),
  status: external_exports.enum(["CONFIRMED", "UNVERIFIED", "BLOCKED"]),
  severity: external_exports.enum(FINDING_SEVERITIES),
  category: external_exports.enum(FINDING_CATEGORIES),
  radarClass: external_exports.number().int().min(1).max(12),
  affectedTaskNums: external_exports.array(external_exports.string().min(1)).min(1),
  filesAndSymbols: external_exports.array(FileSymbolRefSchema).min(1),
  actualImplementation: external_exports.string().min(20),
  requiredArchitecture: external_exports.string().min(15),
  authorityRankClaimed: external_exports.number().int().min(1).max(8),
  evidence: external_exports.string().min(20),
  whyDefect: external_exports.string().min(15),
  requiredCorrection: external_exports.string().min(20),
  dependencies: external_exports.array(external_exports.string()),
  verificationRule: external_exports.string().min(10),
  integrationPriority: external_exports.number().int().min(1).max(10)
}).strict();
var IntegrationAuditorOutputSchema = external_exports.object({
  contractVersion: external_exports.literal("integration-auditor@1"),
  chunkId: external_exports.string().min(1),
  verifiedLocalStrengths: external_exports.array(external_exports.object({
    taskNum: external_exports.string(),
    summary: external_exports.string().min(10),
    citation: FileSymbolRefSchema
  }).strict()),
  findings: external_exports.array(AuditFindingDraftSchema),
  sharedFileConflicts: external_exports.array(external_exports.object({
    path: external_exports.string(),
    competingTaskNums: external_exports.array(external_exports.string()).min(2),
    resolutionStrategy: external_exports.string().min(10)
  }).strict()),
  uninspectedFollowUps: external_exports.array(external_exports.string())
}).strict();
var IntegrationAuditorV1Schema = withHonestExit(IntegrationAuditorOutputSchema);
var CombinationPlannerOutputSchema = external_exports.object({
  contractVersion: external_exports.literal("combination-planner@1"),
  status: external_exports.enum(["planned", "incomplete_audit", "blocked_authority_conflict"]),
  missingFindingIds: external_exports.array(external_exports.string()).optional(),
  blockers: external_exports.array(external_exports.object({
    sourceAPath: external_exports.string(),
    sourceAExcerpt: external_exports.string(),
    sourceBPath: external_exports.string(),
    sourceBExcerpt: external_exports.string(),
    conflictingInvariant: external_exports.string()
  }).strict()),
  waves: external_exports.array(external_exports.object({
    waveIndex: external_exports.number().int().min(0),
    waveLabel: external_exports.string().min(3),
    milestoneCode: external_exports.string().nullable(),
    dependencyRationale: external_exports.string().min(15),
    proofGateSpec: external_exports.string().min(15)
  }).strict()),
  tasks: external_exports.array(external_exports.object({
    id: external_exports.string().regex(/^C\d{2,3}$/),
    waveIndex: external_exports.number().int().min(0),
    title: external_exports.string().min(5),
    riskTier: external_exports.enum(COMBINATION_RISK_ROUTES).optional(),
    isMilestoneGate: external_exports.boolean(),
    estimatedTouchesSecurityOrDb: external_exports.boolean(),
    unitBranches: external_exports.array(external_exports.string()).min(1).max(4),
    architectureInvariants: external_exports.array(external_exports.string()).min(1),
    landNotes: external_exports.array(external_exports.string()),
    freezeContracts: external_exports.array(external_exports.string()).min(1),
    seamFixes: external_exports.array(external_exports.object({
      findingId: external_exports.string().regex(/^F-\d{3}$/),
      summary: external_exports.string().min(10),
      producerSide: external_exports.string().min(5),
      consumerSide: external_exports.string().min(5),
      exactEdit: external_exports.string().min(15),
      proofAssertion: external_exports.string().min(10)
    }).strict()),
    localDefects: external_exports.array(external_exports.object({
      findingId: external_exports.string().regex(/^F-\d{3}$/),
      location: external_exports.string().min(5),
      exactEdit: external_exports.string().min(15)
    }).strict()),
    sharedFiles: external_exports.array(external_exports.string()),
    lockfilePolicy: external_exports.enum(["reconcile_once_in_wave", "no_dep_edits"]),
    doNotRules: external_exports.array(external_exports.string()).min(1),
    innerLoopCommands: external_exports.array(external_exports.string()).min(1),
    waveOrCommitCommands: external_exports.array(external_exports.string()).min(1),
    contextCarryForward: external_exports.array(external_exports.string()).min(1),
    stopConditions: external_exports.array(external_exports.string()).min(1)
  }).strict())
}).strict();
var CombinationPlannerV1Schema = withHonestExit(CombinationPlannerOutputSchema);
var CombinationScoutOutputSchema = external_exports.object({
  contractVersion: external_exports.literal("combination-scout@1"),
  taskCode: external_exports.string().regex(/^C\d{2,3}$/),
  scoutedAtHeadSha: external_exports.string().regex(/^[0-9a-f]{40}$/),
  watchedFiles: external_exports.array(external_exports.object({
    path: external_exports.string(),
    headBlobSha: external_exports.string().nullable(),
    currentExportedSignatures: external_exports.array(external_exports.string())
  }).strict()),
  mergeConflictPredictions: external_exports.array(external_exports.object({
    branch: external_exports.string(),
    file: external_exports.string(),
    conflictKind: external_exports.enum(["both_modified", "add_add", "delete_modify", "clean"]),
    recommendedResolution: external_exports.string()
  }).strict()),
  dirtyPatchAssessments: external_exports.array(external_exports.object({
    patchId: external_exports.string(),
    predictedCleanApply: external_exports.boolean(),
    overlappingChangedFiles: external_exports.array(external_exports.string()),
    notes: external_exports.string()
  }).strict()),
  authorityCheckWarnings: external_exports.array(external_exports.string()),
  requiresWorkspaceInstall: external_exports.boolean()
}).strict();
var CombinationScoutV1Schema = withHonestExit(CombinationScoutOutputSchema);
var CombinationExecutorOutputSchema = external_exports.object({
  contractVersion: external_exports.literal("combination-executor@1"),
  taskCode: external_exports.string().regex(/^C\d{2,3}$/),
  outcome: external_exports.enum(["done", "halted_stop", "blocked_needs_escalation"]),
  baseHeadSha: external_exports.string().regex(/^[0-9a-f]{40}$/),
  newHeadSha: external_exports.string().regex(/^[0-9a-f]{40}$/).nullable(),
  branchesMerged: external_exports.array(external_exports.object({
    branch: external_exports.string(),
    action: external_exports.enum(["already_ancestor", "merged_no_ff"])
  }).strict()),
  patchesApplied: external_exports.array(external_exports.object({
    patchId: external_exports.string(),
    status: external_exports.enum(["applied", "superseded_by_merge", "conflict_halted"])
  }).strict()),
  findingsResolved: external_exports.array(external_exports.string().regex(/^F-\d{3}$/)),
  authorityOverridesApplied: external_exports.array(external_exports.object({
    planStatement: external_exports.string(),
    authoritativeCitation: external_exports.string(),
    actionTaken: external_exports.string()
  }).strict()),
  commandsExecuted: external_exports.array(external_exports.object({
    command: external_exports.string(),
    exitCode: external_exports.number().int(),
    passedCount: external_exports.number().int().nullable(),
    failedCount: external_exports.number().int().nullable(),
    skippedCount: external_exports.number().int().nullable(),
    osDeferredCount: external_exports.number().int().default(0),
    note: external_exports.string()
  }).strict()).min(1),
  alteredSignaturesForDownstream: external_exports.array(external_exports.string()),
  fixingRunNarrative: external_exports.string().min(40),
  stopReason: external_exports.string().nullable()
}).strict();
var CombinationExecutorV1Schema = withHonestExit(CombinationExecutorOutputSchema);
var WaveGateAuditorOutputSchema = external_exports.object({
  contractVersion: external_exports.literal("wave-gate-auditor@1"),
  waveIndex: external_exports.number().int().min(0),
  executionOs: external_exports.enum(EXECUTION_OS_PLATFORMS),
  verifiedCommitSha: external_exports.string().regex(/^[0-9a-f]{40}$/),
  gateOutcome: external_exports.enum(["passed", "passed_with_os_deferred", "failed"]),
  lintHeapMbUsed: external_exports.number().int().nullable(),
  preflightBinariesChecked: external_exports.array(external_exports.string()),
  suiteResults: external_exports.array(external_exports.object({
    suiteName: external_exports.string(),
    testFiles: external_exports.number().int().min(0),
    passed: external_exports.number().int().min(0),
    failed: external_exports.number().int().min(0),
    skipped: external_exports.number().int().min(0),
    exitCode: external_exports.number().int()
  }).strict()).min(1),
  deferredOsNativeAssertions: external_exports.array(external_exports.object({
    suiteName: external_exports.string(),
    testName: external_exports.string(),
    requiredOs: external_exports.enum(["win32", "darwin"]),
    justification: external_exports.string(),
    preservedIntact: external_exports.literal(true)
  }).strict()),
  workingTreeClean: external_exports.boolean(),
  auditSummaryMarkdown: external_exports.string().min(30)
}).strict();
var WaveGateAuditorV1Schema = withHonestExit(WaveGateAuditorOutputSchema);

// ../../packages/shared-contracts/dist/prompts/registry.js
var PROMPT_MODEL_LEVELS = [
  "Cheap",
  "Mid",
  "Senior",
  "Manager",
  "Junior\u2013Senior"
];
var ALL_LEVELS = PROMPT_MODEL_LEVELS;
var CHEAP_OR_MID = ["Cheap", "Mid"];
var INDEPENDENT_FAMILY = /* @__PURE__ */ new Set(["oracle-author@1", "entailment-checker@1"]);
function promptContracts(contracts) {
  for (const [id, contract] of Object.entries(contracts)) {
    if (contract.contractId !== id) {
      throw new Error(`prompt contract key ${id} does not match ${contract.contractId}`);
    }
    if (contract.independentFamily !== INDEPENDENT_FAMILY.has(id)) {
      throw new Error(`independent family flag mismatch for ${id}`);
    }
    if (contract.defaultLevel !== "task-author" && !contract.allowedLevels.includes(contract.defaultLevel)) {
      throw new Error(`default level for ${id} is not in allowedLevels`);
    }
  }
  return Object.freeze(contracts);
}
var discoveryLevel = "Cheap / Mid";
var discoveryStage = "Discovery ([opening prompts](opening-prompts.md))";
var PROMPT_CONTRACTS = promptContracts({
  "opening-review@1": {
    contractId: "opening-review@1",
    level: discoveryLevel,
    defaultLevel: "Cheap",
    allowedLevels: CHEAP_OR_MID,
    stage: discoveryStage,
    independentFamily: false,
    toolAccess: "none",
    output: OpeningReviewV1Schema
  },
  "batch-resolve@1": {
    contractId: "batch-resolve@1",
    level: discoveryLevel,
    defaultLevel: "Cheap",
    allowedLevels: CHEAP_OR_MID,
    stage: discoveryStage,
    independentFamily: false,
    toolAccess: "none",
    output: BatchResolveV1Schema
  },
  "clarify@1": {
    contractId: "clarify@1",
    level: discoveryLevel,
    defaultLevel: "Cheap",
    allowedLevels: CHEAP_OR_MID,
    stage: discoveryStage,
    independentFamily: false,
    toolAccess: "none",
    output: ClarifyV1Schema
  },
  "router@1": {
    contractId: "router@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Steering",
    independentFamily: false,
    toolAccess: "none",
    output: RouterV1Schema
  },
  "spec-expander@1": {
    contractId: "spec-expander@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Spec expansion",
    independentFamily: false,
    toolAccess: "none",
    output: SpecExpanderV1Schema
  },
  "contradiction-check@1": {
    contractId: "contradiction-check@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Spec expansion",
    independentFamily: false,
    toolAccess: "none",
    output: ContradictionCheckV1Schema
  },
  "feature-researcher@1": {
    contractId: "feature-researcher@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Research",
    independentFamily: false,
    toolAccess: "scoped",
    output: FeatureResearcherV1Schema
  },
  "system-architect@1": {
    contractId: "system-architect@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Manager"],
    stage: "Architecture",
    independentFamily: false,
    toolAccess: "none",
    output: SystemArchitectV1Schema
  },
  "feature-architect@1": {
    contractId: "feature-architect@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Architecture (just in time)",
    independentFamily: false,
    toolAccess: "none",
    output: FeatureArchitectV1Schema
  },
  "master-planner@1": {
    contractId: "master-planner@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Manager"],
    stage: "Planning",
    independentFamily: false,
    toolAccess: "none",
    output: MasterPlannerV1Schema
  },
  "feature-planner@1": {
    contractId: "feature-planner@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Planning (just in time)",
    independentFamily: false,
    toolAccess: "none",
    output: FeaturePlannerV1Schema
  },
  "leaf-worker@1": {
    contractId: "leaf-worker@1",
    level: "Junior\u2013Senior",
    defaultLevel: "Junior\u2013Senior",
    allowedLevels: ["Junior\u2013Senior"],
    stage: "Coding",
    independentFamily: false,
    toolAccess: "scoped",
    output: LeafWorkerV1Schema
  },
  "blind-binder@1": {
    contractId: "blind-binder@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Verification",
    independentFamily: false,
    toolAccess: "scoped",
    output: BlindBinderV1Schema
  },
  "reviewer@1": {
    contractId: "reviewer@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "High-risk diffs",
    independentFamily: false,
    toolAccess: "none",
    output: ReviewerV1Schema
  },
  "feature-integrator@1": {
    contractId: "feature-integrator@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Integration",
    independentFamily: false,
    toolAccess: "scoped",
    output: FeatureIntegratorV1Schema
  },
  "project-integrator@1": {
    contractId: "project-integrator@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Manager"],
    stage: "Merge queue",
    independentFamily: false,
    toolAccess: "scoped",
    output: ProjectIntegratorV1Schema
  },
  "final-project-auditor@1": {
    contractId: "final-project-auditor@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Manager"],
    stage: "Completion",
    independentFamily: false,
    toolAccess: "none",
    output: FinalProjectAuditorV1Schema
  },
  "investigator@1": {
    contractId: "investigator@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Mystery bugs",
    independentFamily: false,
    toolAccess: "scoped",
    output: InvestigatorV1Schema
  },
  "ci-triage@1": {
    contractId: "ci-triage@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "CI failures",
    independentFamily: false,
    toolAccess: "none",
    output: CiTriageV1Schema
  },
  "oracle-author@1": {
    contractId: "oracle-author@1",
    level: "Senior, different model family from the planner where available",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Planning (checks)",
    independentFamily: true,
    toolAccess: "none",
    output: OracleAuthorV1Schema
  },
  "entailment-checker@1": {
    contractId: "entailment-checker@1",
    level: "Cheap, independent family where available",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Discovery, research, intake",
    independentFamily: true,
    toolAccess: "none",
    output: EntailmentCheckerV1Schema
  },
  "ask-owner-responder@1": {
    contractId: "ask-owner-responder@1",
    level: "The task author's level",
    defaultLevel: "task-author",
    allowedLevels: ALL_LEVELS,
    stage: "Coding (live questions and disputes)",
    independentFamily: false,
    toolAccess: "none",
    output: AskOwnerResponderV1Schema
  },
  "doc-import@1": {
    contractId: "doc-import@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Markdown edits to generated views",
    independentFamily: false,
    toolAccess: "none",
    output: DocImportV1Schema
  },
  "intake-extractor@1": {
    contractId: "intake-extractor@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Documents and screenshots",
    independentFamily: false,
    toolAccess: "none",
    output: IntakeExtractorV1Schema
  },
  "issue-triage@1": {
    contractId: "issue-triage@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "External bug reports",
    independentFamily: false,
    toolAccess: "none",
    output: IssueTriageV1Schema
  },
  "module-card-writer@1": {
    contractId: "module-card-writer@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Brownfield reading (L2)",
    independentFamily: false,
    toolAccess: "none",
    output: ModuleCardWriterV1Schema
  },
  "sweep-planner@1": {
    contractId: "sweep-planner@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Senior"],
    stage: "Sweeps",
    independentFamily: false,
    toolAccess: "none",
    output: SweepPlannerV1Schema
  },
  "sweep-worker@1": {
    contractId: "sweep-worker@1",
    level: "Mid",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "Sweeps",
    independentFamily: false,
    toolAccess: "scoped",
    output: SweepWorkerV1Schema
  },
  "visual-steer@1": {
    contractId: "visual-steer@1",
    level: "Mid with vision",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "App preview point-to-fix",
    independentFamily: false,
    toolAccess: "none",
    output: VisualSteerV1Schema
  },
  "taste-reviewer@1": {
    contractId: "taste-reviewer@1",
    level: "Mid with vision",
    defaultLevel: "Mid",
    allowedLevels: ["Mid"],
    stage: "UI review (advisory)",
    independentFamily: false,
    toolAccess: "none",
    output: TasteReviewerV1Schema
  },
  "turn-summarizer@1": {
    contractId: "turn-summarizer@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Worker loop compaction",
    independentFamily: false,
    toolAccess: "none",
    output: TurnSummarizerV1Schema
  },
  "cockpit-explainer@1": {
    contractId: "cockpit-explainer@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: ["Cheap"],
    stage: "Cockpit \u201CExplain\u201D",
    independentFamily: false,
    toolAccess: "none",
    output: CockpitExplainerV1Schema
  },
  "vision-reconciler@1": {
    contractId: "vision-reconciler@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Mid", "Senior"],
    stage: "Brownfield reconciliation",
    independentFamily: false,
    toolAccess: "none",
    output: VisionReconcilerV1Schema
  },
  "capability-clusterer@1": {
    contractId: "capability-clusterer@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: CHEAP_OR_MID,
    stage: "Brownfield clustering",
    independentFamily: false,
    toolAccess: "none",
    output: CapabilityClustererV1Schema
  },
  "integration-auditor@1": {
    contractId: "integration-auditor@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Mid", "Senior"],
    stage: "Combination audit",
    independentFamily: false,
    toolAccess: "none",
    output: IntegrationAuditorV1Schema
  },
  "combination-planner@1": {
    contractId: "combination-planner@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Senior", "Manager"],
    stage: "Combination planning",
    independentFamily: false,
    toolAccess: "none",
    output: CombinationPlannerV1Schema
  },
  "combination-scout@1": {
    contractId: "combination-scout@1",
    level: "Cheap",
    defaultLevel: "Cheap",
    allowedLevels: CHEAP_OR_MID,
    stage: "Combination lookahead",
    independentFamily: false,
    toolAccess: "none",
    output: CombinationScoutV1Schema
  },
  "combination-executor@1": {
    contractId: "combination-executor@1",
    level: "Senior",
    defaultLevel: "Senior",
    allowedLevels: ["Mid", "Senior"],
    stage: "Combination execution",
    independentFamily: false,
    toolAccess: "scoped",
    output: CombinationExecutorV1Schema
  },
  "wave-gate-auditor@1": {
    contractId: "wave-gate-auditor@1",
    level: "Manager",
    defaultLevel: "Manager",
    allowedLevels: ["Senior", "Manager"],
    stage: "Combination wave gate",
    independentFamily: false,
    toolAccess: "none",
    output: WaveGateAuditorV1Schema
  }
});
var PROMPT_CONTRACT_IDS = Object.keys(PROMPT_CONTRACTS);
var SCOPED_TOOLS = /* @__PURE__ */ new Set([
  "feature-researcher@1",
  "leaf-worker@1",
  "blind-binder@1",
  "feature-integrator@1",
  "project-integrator@1",
  "investigator@1",
  "sweep-worker@1",
  "combination-executor@1"
]);
for (const id of PROMPT_CONTRACT_IDS) {
  const contract = PROMPT_CONTRACTS[id];
  const expected = SCOPED_TOOLS.has(id) ? "scoped" : "none";
  if (contract.toolAccess !== expected) {
    throw new Error(`tool access for ${id} must be ${expected}`);
  }
}

// ../../packages/shared-contracts/dist/vocabularies/basis-status.js
var SETTLED_BASES = [
  "explicit",
  "derived",
  "delegated",
  "defaulted",
  "proposed",
  "observed"
];
var CRITERION_STATUSES = [
  "open",
  "partial",
  "missing",
  "conflict",
  "asked",
  "deferred",
  "not_applicable",
  "settled"
];
var SettledBasisSchema = external_exports.enum(SETTLED_BASES);
var CriterionStatusSchema = external_exports.enum(CRITERION_STATUSES);
var isSettledBasis = isOneOf(SETTLED_BASES);
var isCriterionStatus = isOneOf(CRITERION_STATUSES);

// ../../packages/shared-contracts/dist/vocabularies/currency.js
var CURRENCY_CODE_PATTERN = /^(?:usd|slots:local|allowance:[A-Za-z0-9][A-Za-z0-9._:-]*)$/u;
var CurrencyCodeSchema = external_exports.string().regex(CURRENCY_CODE_PATTERN);
var MAX_SAFE2 = BigInt(Number.MAX_SAFE_INTEGER);

// ../../packages/shared-contracts/dist/vocabularies/names.js
var NAME_KINDS = [
  "http_route",
  "page_route",
  "db_table",
  "db_column",
  "db_index",
  "db_constraint",
  "env_var",
  "storage_key",
  "cookie_name",
  "cache_prefix",
  "event",
  "queue",
  "job",
  "permission",
  "feature_flag",
  "i18n_namespace",
  "cli_command"
];
var NameKindSchema = external_exports.enum(NAME_KINDS);
var isNameKind = isOneOf(NAME_KINDS);

// ../../packages/shared-contracts/dist/vocabularies/stages.js
var PROJECT_STAGES = ["prototype", "mvp", "production"];
var MODEL_LEVELS = ["Junior", "Mid", "Senior", "Manager"];
var SANDBOX_TIERS2 = ["A", "B", "C", "D", "E"];
var RUNTIME_MODES = ["wrapped", "stripped", "own_loop"];
var RUNTIME_COST_CLASSES = ["light", "session_process"];
var ProjectStageSchema = external_exports.enum(PROJECT_STAGES);
var ModelLevelSchema = external_exports.enum(MODEL_LEVELS);
var SandboxTierSchema = external_exports.enum(SANDBOX_TIERS2);
var RuntimeModeSchema = external_exports.enum(RUNTIME_MODES);
var RuntimeCostClassSchema = external_exports.enum(RUNTIME_COST_CLASSES);
var isProjectStage = isOneOf(PROJECT_STAGES);
var isModelLevel = isOneOf(MODEL_LEVELS);
var isSandboxTier = isOneOf(SANDBOX_TIERS2);
var isRuntimeMode = isOneOf(RUNTIME_MODES);
var isRuntimeCostClass = isOneOf(RUNTIME_COST_CLASSES);

// ../../packages/shared-contracts/dist/vocabularies/touches.js
var TOUCHES_TAG_GROUPS = [
  {
    group: "Data sensitivity",
    tags: ["personal_data", "credentials", "money", "user_content"]
  },
  {
    group: "Identity",
    tags: ["authn", "authz", "session"]
  },
  {
    group: "Time",
    tags: ["scheduling", "time_display"]
  },
  {
    group: "I/O",
    tags: [
      "file_upload",
      "file_download",
      "external_api",
      "inbound_webhook",
      "outbound_message",
      "background_job",
      "realtime"
    ]
  },
  {
    group: "Data operations",
    tags: ["destructive_write", "bulk_write", "migration", "search"]
  },
  {
    group: "UI",
    tags: ["form_input", "route", "interactive_ui"]
  },
  {
    group: "Operations",
    tags: ["logging", "config_env", "caching", "rate_limited", "concurrent_edit"]
  }
];
var TOUCHES_TAGS2 = [
  "personal_data",
  "credentials",
  "money",
  "user_content",
  "authn",
  "authz",
  "session",
  "scheduling",
  "time_display",
  "file_upload",
  "file_download",
  "external_api",
  "inbound_webhook",
  "outbound_message",
  "background_job",
  "realtime",
  "destructive_write",
  "bulk_write",
  "migration",
  "search",
  "form_input",
  "route",
  "interactive_ui",
  "logging",
  "config_env",
  "caching",
  "rate_limited",
  "concurrent_edit"
];
var TouchesTagSchema2 = external_exports.enum(TOUCHES_TAGS2);
var isTouchesTag = isOneOf(TOUCHES_TAGS2);

// ../../packages/shared-contracts/dist/vocabularies/invariants.js
var vocabularyCounts = {
  nodeKinds: NODE_KINDS.length,
  edgeTypes: EDGE_TYPES.length,
  taskStates: TASK_STATES.length,
  featureStates: FEATURE_STATES.length,
  projectStates: PROJECT_STATES.length,
  changeClasses: CHANGE_CLASSES.length,
  holdReasons: HOLD_REASONS.length,
  inboxKinds: INBOX_KINDS.length,
  effectStates: EFFECT_STATES2.length,
  retentionClasses: RETENTION_CLASSES.length,
  priorityClasses: PRIORITY_CLASSES.length,
  settledBases: SETTLED_BASES.length,
  criterionStatuses: CRITERION_STATUSES.length,
  touchesTags: TOUCHES_TAGS2.length,
  touchesGroups: TOUCHES_TAG_GROUPS.length,
  nameKinds: NAME_KINDS.length,
  projectStages: PROJECT_STAGES.length,
  modelLevels: MODEL_LEVELS.length,
  sandboxTiers: SANDBOX_TIERS2.length,
  runtimeModes: RUNTIME_MODES.length,
  runtimeCostClasses: RUNTIME_COST_CLASSES.length
};

// ../../packages/shared-contracts/dist/vocabularies/scope.js
var ScopePredicateSchema2 = external_exports.object({
  any: external_exports.array(TouchesTagSchema2).min(1).optional(),
  all: external_exports.array(TouchesTagSchema2).min(1).optional()
}).strict().superRefine((value, context) => {
  const anyCount = value.any?.length ?? 0;
  const allCount = value.all?.length ?? 0;
  if (anyCount === 0 && allCount === 0) {
    context.addIssue({
      code: external_exports.ZodIssueCode.custom,
      message: "Scope predicate must include a non-empty any list, a non-empty all list, or both"
    });
  }
});

// ../../packages/shared-contracts/dist/telemetry/redactor.js
import { Buffer as Buffer2 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";

// ../../packages/shared-contracts/dist/telemetry/util.js
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function joinParts(parts) {
  return parts.join("");
}

// ../../packages/shared-contracts/dist/telemetry/patterns.js
var SECRET_LABEL = {
  stripeLive: "SK_LIVE",
  stripeTest: "SK_TEST",
  anthropic: "ANTHROPIC_KEY",
  openaiProject: "OPENAI_PROJECT_KEY",
  openRouter: "OPENROUTER_KEY",
  google: "GOOGLE_API_KEY",
  github: "GITHUB_TOKEN",
  githubOauth: "GITHUB_OAUTH",
  githubFine: "GITHUB_FINE_GRAINED_PAT",
  aws: "AWS_ACCESS_KEY",
  pem: "PEM_PRIVATE_KEY",
  bearerJwt: "BEARER_JWT",
  urlBasicAuth: "URL_BASIC_AUTH",
  highEntropy: "HIGH_ENTROPY"
};
var STRIPE_LIVE = joinParts(["sk", "_live_"]);
var STRIPE_TEST = joinParts(["sk", "_test_"]);
var ANTHROPIC = joinParts(["sk-ant", "-"]);
var OPENAI_PROJECT = joinParts(["sk-proj", "-"]);
var OPENROUTER = joinParts(["sk-or", "-v1-"]);
var GITHUB = joinParts(["ghp", "_"]);
var GITHUB_OAUTH = joinParts(["gho", "_"]);
var GITHUB_FINE = joinParts(["github", "_pat_"]);
var AWS = joinParts(["AK", "IA"]);
var BEGIN = "BEGIN";
var PRIVATE_KEY = "PRIVATE KEY";
var ASSIGNMENT_KEY = "password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret";
var ASSIGNMENT_OPERATOR = String.raw`(?:(?<![!=<>:])=(?!=)|(?<!:):(?!:))`;
function fullMatch(match) {
  const start = match.index ?? 0;
  return { start, end: start + match[0].length };
}
function prefixPattern(prefix, suffixSource, label) {
  return {
    source: `(?<![A-Za-z0-9])${escapeRegExp(prefix)}${suffixSource}`,
    flags: "g",
    label
  };
}
var PEM_KIND = "(?: RSA| DSA| EC| OPENSSH| ENCRYPTED)?";
var PEM_HEADER = `-----${BEGIN}${PEM_KIND} ${PRIVATE_KEY}-----`;
var PEM_FOOTER = `-----END${PEM_KIND} ${PRIVATE_KEY}-----`;
var PATTERNS = [
  {
    source: `${PEM_HEADER}[\\s\\S]{0,65536}?${PEM_FOOTER}`,
    flags: "g",
    label: SECRET_LABEL.pem
  },
  {
    source: PEM_HEADER,
    flags: "g",
    label: SECRET_LABEL.pem
  },
  prefixPattern(STRIPE_LIVE, "[A-Za-z0-9]{16,}", SECRET_LABEL.stripeLive),
  prefixPattern(STRIPE_TEST, "[A-Za-z0-9]{16,}", SECRET_LABEL.stripeTest),
  prefixPattern(ANTHROPIC, "[A-Za-z0-9_\\-]{20,}", SECRET_LABEL.anthropic),
  prefixPattern(OPENAI_PROJECT, "[A-Za-z0-9_\\-]{20,}", SECRET_LABEL.openaiProject),
  prefixPattern(OPENROUTER, "[A-Za-z0-9]{20,}", SECRET_LABEL.openRouter),
  prefixPattern("AIza", "[0-9A-Za-z_\\-]{35}(?![0-9A-Za-z_\\-])", SECRET_LABEL.google),
  prefixPattern(GITHUB, "[A-Za-z0-9]{36}(?![A-Za-z0-9])", SECRET_LABEL.github),
  prefixPattern(GITHUB_OAUTH, "[A-Za-z0-9]{36}(?![A-Za-z0-9])", SECRET_LABEL.githubOauth),
  prefixPattern(GITHUB_FINE, "[A-Za-z0-9_]{22,}", SECRET_LABEL.githubFine),
  prefixPattern(AWS, "[0-9A-Z]{16}(?![0-9A-Z])", SECRET_LABEL.aws),
  {
    source: String.raw`\bBearer\s+eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}`,
    flags: "gi",
    label: SECRET_LABEL.bearerJwt
  },
  {
    source: String.raw`\b([a-z][a-z0-9+.-]{0,40}:\/\/)([^\/\s:@]+):([^\/\s@]{8,})@`,
    flags: "gi",
    label: SECRET_LABEL.urlBasicAuth,
    select: urlCredentials
  },
  {
    source: String.raw`(?:["'])?(?:${ASSIGNMENT_KEY})(?:["'])?\s*${ASSIGNMENT_OPERATOR}\s*(["'])([^"'\r\n]{20,})\1`,
    flags: "gi",
    label: SECRET_LABEL.highEntropy,
    select: (match) => quotedAssignment(match)
  },
  {
    source: String.raw`(?:["'])?(?:${ASSIGNMENT_KEY})(?:["'])?\s*${ASSIGNMENT_OPERATOR}\s*([^\s"'\\\`;,)}\]]{20,})`,
    flags: "gi",
    label: SECRET_LABEL.highEntropy,
    select: (match) => unquotedAssignment(match)
  }
];
function urlCredentials(match) {
  const scheme = match[1];
  const user = match[2];
  const password = match[3];
  if (!scheme || !user || !password || password.length < 8)
    return void 0;
  const start = (match.index ?? 0) + scheme.length;
  return { start, end: start + user.length + 1 + password.length };
}
function quotedAssignment(match) {
  const value = match[2];
  if (!value || !isHighEntropySecret(value))
    return void 0;
  const start = (match.index ?? 0) + match[0].length - value.length - 1;
  if (start < (match.index ?? 0))
    return void 0;
  return { start, end: start + value.length };
}
function unquotedAssignment(match) {
  const value = match[1];
  if (!value || !isHighEntropySecret(value))
    return void 0;
  const start = (match.index ?? 0) + match[0].length - value.length;
  return { start, end: start + value.length };
}
var PLACEHOLDER_MARKERS = [
  "replace_me",
  "changeme",
  "change_me",
  "your_api_key",
  "your-api-key",
  "placeholder",
  "example",
  "redacted",
  "password",
  "secret"
];
function isHighEntropySecret(value) {
  if (value.length < 20)
    return false;
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value))
    return false;
  if (/^[0-9a-f]{40}$/i.test(value) || /^[0-9a-f]{64}$/i.test(value))
    return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return false;
  }
  const lowered = value.toLowerCase();
  for (const marker of PLACEHOLDER_MARKERS) {
    if (lowered.includes(marker))
      return false;
  }
  if (sequentialRatio(value) > 0.6)
    return false;
  return shannonEntropy(value) >= 3.8;
}
function sequentialRatio(value) {
  if (value.length < 2)
    return 0;
  let sequential = 0;
  for (let index = 1; index < value.length; index += 1) {
    const previous = value.charCodeAt(index - 1);
    const current = value.charCodeAt(index);
    if (Math.abs(current - previous) === 1)
      sequential += 1;
  }
  return sequential / (value.length - 1);
}
function shannonEntropy(value) {
  const counts = /* @__PURE__ */ new Map();
  for (const character of value) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count2 of counts.values()) {
    const probability = count2 / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}
function collect(text2, pattern) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, flags);
  const spans = [];
  for (const match of text2.matchAll(regex)) {
    const range = pattern.select ? pattern.select(match) : fullMatch(match);
    if (!range || range.end <= range.start)
      continue;
    spans.push({ start: range.start, end: range.end, label: pattern.label });
  }
  return spans;
}
function findBuiltinSecretSpans(text2) {
  if (text2.length === 0 || !mayContainBuiltinSecret(text2))
    return [];
  const spans = [];
  for (const pattern of PATTERNS) {
    for (const span of collect(text2, pattern))
      spans.push(span);
  }
  return spans;
}
var PARTIAL_PREFIX_MARKERS = [
  { prefix: STRIPE_LIVE, boundary: true },
  { prefix: STRIPE_TEST, boundary: true },
  { prefix: ANTHROPIC, boundary: true },
  { prefix: OPENAI_PROJECT, boundary: true },
  { prefix: OPENROUTER, boundary: true },
  { prefix: GITHUB, boundary: true },
  { prefix: GITHUB_OAUTH, boundary: true },
  { prefix: GITHUB_FINE, boundary: true },
  { prefix: AWS, boundary: true },
  { prefix: "AIza", boundary: true },
  { prefix: "Bearer ", boundary: true },
  { prefix: "bearer ", boundary: true },
  { prefix: `-----${BEGIN}`, boundary: false }
];
var PARTIAL_TOKEN_TAIL = new RegExp(`(?<![A-Za-z0-9])(?:${[
  `${escapeRegExp(STRIPE_LIVE)}[A-Za-z0-9]*`,
  `${escapeRegExp(STRIPE_TEST)}[A-Za-z0-9]*`,
  `${escapeRegExp(ANTHROPIC)}[A-Za-z0-9_-]*`,
  `${escapeRegExp(OPENAI_PROJECT)}[A-Za-z0-9_-]*`,
  `${escapeRegExp(OPENROUTER)}[A-Za-z0-9]*`,
  `${escapeRegExp(GITHUB)}[A-Za-z0-9]*`,
  `${escapeRegExp(GITHUB_OAUTH)}[A-Za-z0-9]*`,
  `${escapeRegExp(GITHUB_FINE)}[A-Za-z0-9_]*`,
  `${escapeRegExp(AWS)}[0-9A-Z]*`,
  `AIza[0-9A-Za-z_-]*`,
  `Bearer\\s+[A-Za-z0-9_.-]*`
].join("|")})$`, "i");
var PARTIAL_URL_AUTH_TAIL = /\b[a-z][a-z0-9+.-]{0,40}:\/\/[^\s:@/]+:[^\s@/]*$/i;
var PARTIAL_QUOTED_ASSIGN_TAIL = new RegExp(`(?:["'])?(?:${ASSIGNMENT_KEY})(?:["'])?\\s*${ASSIGNMENT_OPERATOR}\\s*(["'])[^"'\\r\\n]*$`, "i");
var PARTIAL_UNQUOTED_ASSIGN_TAIL = new RegExp(`(?:["'])?(?:${ASSIGNMENT_KEY})(?:["'])?\\s*${ASSIGNMENT_OPERATOR}\\s*[^\\s"'\\\\\`;,)}\\]]+$`, "i");
var PARTIAL_PEM_HEADER_TAIL = new RegExp(`-----${BEGIN}${PEM_KIND}(?:\\s+(?:P(?:R(?:I(?:V(?:A(?:T(?:E(?:\\s+K(?:E(?:Y)?)?)?)?)?)?)?)?)?)?)?(?:-*)?$`);
var MAX_PARTIAL_LOOKBACK = 2048;
function findBuiltinPartialStart(text2) {
  if (text2.length === 0)
    return void 0;
  let earliest;
  const record = (index) => {
    if (earliest === void 0 || index < earliest)
      earliest = index;
  };
  const pemLookbackStart = Math.max(0, text2.length - 65536);
  const pemTail = text2.slice(pemLookbackStart);
  const pemIndex = pemTail.lastIndexOf(`-----${BEGIN}`);
  if (pemIndex >= 0) {
    const pemCandidate = pemTail.slice(pemIndex);
    if (!new RegExp(PEM_FOOTER).test(pemCandidate)) {
      record(pemLookbackStart + pemIndex);
    }
  }
  const lookbackStart = Math.max(0, text2.length - MAX_PARTIAL_LOOKBACK);
  const tail = text2.slice(lookbackStart);
  for (const regex of [
    PARTIAL_TOKEN_TAIL,
    PARTIAL_URL_AUTH_TAIL,
    PARTIAL_QUOTED_ASSIGN_TAIL,
    PARTIAL_UNQUOTED_ASSIGN_TAIL,
    PARTIAL_PEM_HEADER_TAIL
  ]) {
    const match = regex.exec(tail);
    if (match && match.index !== void 0) {
      record(lookbackStart + match.index);
    }
  }
  for (const { prefix, boundary } of PARTIAL_PREFIX_MARKERS) {
    const maxLen = Math.min(prefix.length - 1, tail.length);
    for (let len = maxLen; len >= 1; len -= 1) {
      if (!tail.endsWith(prefix.slice(0, len)))
        continue;
      const startInTail = tail.length - len;
      const globalStart = lookbackStart + startInTail;
      if (boundary && globalStart > 0 && /[A-Za-z0-9]/.test(text2[globalStart - 1] ?? "")) {
        continue;
      }
      record(globalStart);
      break;
    }
  }
  return earliest;
}
function mayContainBuiltinSecret(text2) {
  if (text2.includes("sk") || text2.includes("gh") || text2.includes("AIza") || text2.includes("AK") || text2.includes("eyJ") || text2.includes("BEGIN") || text2.includes("Bearer") || text2.includes("bearer") || text2.includes("://")) {
    return true;
  }
  return /password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret/i.test(text2);
}

// ../../packages/shared-contracts/dist/telemetry/sanitize.js
var SENSITIVE_HEADERS = /* @__PURE__ */ new Map([
  ["authorization", "AUTHORIZATION"],
  ["cookie", "COOKIE"],
  ["set-cookie", "SET_COOKIE"],
  ["x-api-key", "X_API_KEY"]
]);
function sensitiveHeaderLabel(name) {
  return SENSITIVE_HEADERS.get(name.toLowerCase());
}
function sanitizeForLog(value, redactText) {
  return walk(value, redactText, /* @__PURE__ */ new WeakSet());
}
function walk(value, redactText, seen) {
  if (value === null)
    return null;
  if (typeof value === "string")
    return redactText(value);
  if (typeof value === "number" || typeof value === "boolean")
    return value;
  if (typeof value === "bigint")
    return redactText(String(value));
  if (typeof value === "undefined")
    return void 0;
  if (typeof value === "function")
    return "[Function]";
  if (typeof value === "symbol")
    return "[Symbol]";
  if (typeof value !== "object")
    return redactText(String(value));
  if (seen.has(value))
    return "[Circular]";
  seen.add(value);
  if (value instanceof Date) {
    const rendered = Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
    return redactText(rendered);
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) {
    return { type: "Buffer", byteLength: value.byteLength };
  }
  if (value instanceof ArrayBuffer) {
    return { type: "ArrayBuffer", byteLength: value.byteLength };
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return { type: value.constructor.name || "TypedArray", byteLength: value.byteLength };
  }
  if (value instanceof Error)
    return sanitizeError(value, redactText, seen);
  if (value instanceof RegExp)
    return redactText(String(value));
  if (value instanceof Map)
    return sanitizeMap(value, redactText, seen);
  if (value instanceof Set)
    return [...value].map((entry) => walk(entry, redactText, seen) ?? null);
  if (Array.isArray(value)) {
    return value.map((entry) => walk(entry, redactText, seen) ?? null);
  }
  return sanitizeObject(value, redactText, seen);
}
function sanitizeError(error, redactText, seen) {
  const sanitized = {
    name: redactText(error.name),
    message: redactText(error.message)
  };
  if (typeof error.stack === "string")
    sanitized.stack = redactText(error.stack);
  if (error.cause !== void 0)
    sanitized.cause = walk(error.cause, redactText, seen);
  if (error instanceof AggregateError) {
    sanitized.errors = error.errors.map((entry) => walk(entry, redactText, seen) ?? null);
  }
  return sanitized;
}
function sanitizeMap(map, redactText, seen) {
  const sanitized = {};
  for (const [key, entry] of map) {
    const rendered = typeof key === "string" ? key : key === void 0 ? "undefined" : String(key);
    sanitized[redactText(rendered)] = walk(entry, redactText, seen);
  }
  return sanitized;
}
function sanitizeObject(value, redactText, seen) {
  const sanitized = {};
  for (const [key, entry] of Object.entries(value)) {
    const header = sensitiveHeaderLabel(key);
    if (header) {
      sanitized[redactText(key)] = `[REDACTED:${header}]`;
      continue;
    }
    if (key.toLowerCase() === "headers" && Array.isArray(entry)) {
      sanitized[redactText(key)] = entry.map((item) => sanitizeHeaderPair(item, redactText, seen));
      continue;
    }
    const walked = walk(entry, redactText, seen);
    if (walked !== void 0)
      sanitized[redactText(key)] = walked;
  }
  return sanitized;
}
function sanitizeHeaderPair(item, redactText, seen) {
  if (!Array.isArray(item) || typeof item[0] !== "string")
    return walk(item, redactText, seen) ?? null;
  const header = sensitiveHeaderLabel(item[0]);
  if (!header)
    return walk(item, redactText, seen) ?? null;
  const copy = [item[0], `[REDACTED:${header}]`];
  for (let index = 2; index < item.length; index += 1) {
    copy.push(walk(item[index], redactText, seen) ?? null);
  }
  return copy;
}

// ../../packages/shared-contracts/dist/telemetry/redactor.js
var MIN_REGISTERED_SECRET_LENGTH = 8;
var DEFAULT_STREAM_OVERLAP = 8192;
var LABEL_PATTERN = /^[A-Z0-9_]+$/;
function normalizeRedactionLabel(label) {
  const cleaned = label.trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
  if (cleaned.length === 0 || !LABEL_PATTERN.test(cleaned))
    return "SECRET";
  return cleaned;
}
function redactionPlaceholder(label) {
  return `[REDACTED:${normalizeRedactionLabel(label)}]`;
}
var SecretRedactor = class {
  vault = [];
  register(label, value) {
    if (typeof value !== "string" || value.length === 0)
      return;
    const normalized = normalizeRedactionLabel(label);
    if (value.length < MIN_REGISTERED_SECRET_LENGTH) {
      this.forget(normalized);
      return;
    }
    const entry = createVaultEntry(normalized, value);
    const existing = this.vault.findIndex((item) => item.label === normalized);
    if (existing >= 0)
      this.vault[existing] = entry;
    else
      this.vault.push(entry);
  }
  forget(label) {
    const normalized = normalizeRedactionLabel(label);
    const index = this.vault.findIndex((item) => item.label === normalized);
    if (index < 0)
      return false;
    this.vault.splice(index, 1);
    return true;
  }
  redact(text2) {
    if (typeof text2 !== "string" || text2.length === 0)
      return text2;
    if (this.vault.length === 0 && !mayContainBuiltinSecret(text2))
      return text2;
    const hits = this.collect(text2);
    if (hits.length === 0)
      return text2;
    let output = "";
    let cursor = 0;
    for (const hit of hits) {
      output += text2.slice(cursor, hit.start);
      output += `[REDACTED:${hit.label}]`;
      cursor = hit.end;
    }
    output += text2.slice(cursor);
    return output;
  }
  redactValue(value) {
    return sanitizeForLog(value, (text2) => this.redact(text2));
  }
  redactHeaders(headers) {
    const input2 = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === void 0)
        continue;
      input2[name] = typeof value === "string" ? value : value.join("\n");
    }
    const redacted = this.redactValue(input2);
    const output = {};
    if (!redacted || typeof redacted !== "object" || Array.isArray(redacted))
      return output;
    for (const [name, value] of Object.entries(redacted)) {
      output[name] = typeof value === "string" ? value : redactionPlaceholder(sensitiveHeaderLabel(name) ?? "SECRET");
    }
    return output;
  }
  scanForSecrets(text2) {
    if (typeof text2 !== "string" || text2.length === 0)
      return [];
    return this.collect(text2).map((hit) => ({
      start: hit.start,
      end: hit.end,
      label: hit.label,
      source: hit.source
    }));
  }
  openStream(options) {
    const overlap = options?.overlap ?? DEFAULT_STREAM_OVERLAP;
    return new StreamingRedactor(this, overlap);
  }
  collectHits(text2) {
    return this.collect(text2);
  }
  findPartialStart(text2, fromIndex = 0) {
    const tail = fromIndex > 0 ? text2.slice(fromIndex) : text2;
    if (tail.length === 0)
      return void 0;
    let earliest = findBuiltinPartialStart(tail);
    for (const entry of this.vault) {
      for (const variant of entry.variants) {
        const maxLen = Math.min(variant.length - 1, tail.length);
        for (let len = maxLen; len >= 1; len -= 1) {
          if (!tail.endsWith(variant.slice(0, len)))
            continue;
          const start = tail.length - len;
          if (earliest === void 0 || start < earliest)
            earliest = start;
          break;
        }
      }
    }
    return earliest === void 0 ? void 0 : fromIndex + earliest;
  }
  collect(text2) {
    const hits = [];
    if (mayContainBuiltinSecret(text2)) {
      for (const span of findBuiltinSecretSpans(text2)) {
        hits.push({ start: span.start, end: span.end, label: span.label, source: "pattern" });
      }
    }
    for (const entry of this.vault) {
      for (const variant of entry.variants) {
        let from = 0;
        while (from <= text2.length - variant.length) {
          const index = text2.indexOf(variant, from);
          if (index < 0)
            break;
          hits.push({
            start: index,
            end: index + variant.length,
            label: entry.label,
            source: "vault"
          });
          from = index + variant.length;
        }
      }
    }
    return resolveHits(hits);
  }
};
var patternScanner = new SecretRedactor();
var StreamingRedactor = class {
  redactor;
  overlap;
  pending = "";
  decoder = new StringDecoder("utf8");
  constructor(redactor, overlap) {
    this.redactor = redactor;
    this.overlap = overlap;
    if (!Number.isInteger(overlap) || overlap < 1) {
      throw new RangeError("stream overlap must be a positive integer");
    }
  }
  push(chunk) {
    const text2 = typeof chunk === "string" ? chunk : this.decoder.write(Buffer2.from(chunk));
    const combined = this.pending + text2;
    if (combined.length <= this.overlap) {
      this.pending = combined;
      return "";
    }
    const hits = this.redactor.collectHits(combined);
    let cut = combined.length - this.overlap;
    const lastHitEnd = hits.length > 0 ? hits[hits.length - 1]?.end ?? 0 : 0;
    const partialStart = this.redactor.findPartialStart(combined, lastHitEnd);
    if (partialStart !== void 0 && partialStart < cut) {
      cut = partialStart;
    }
    for (const hit of hits) {
      if (hit.start < cut && hit.end > cut) {
        if (hit.start > 0) {
          cut = hit.start;
        } else if (hit.end < combined.length) {
          cut = hit.end;
        } else {
          this.pending = combined;
          return "";
        }
        break;
      }
    }
    if (cut <= 0) {
      this.pending = combined;
      return "";
    }
    this.pending = combined.slice(cut);
    return renderRedactedPrefix(combined, cut, hits);
  }
  flush() {
    const tail = this.decoder.end();
    const combined = this.pending + tail;
    this.pending = "";
    return this.redactor.redact(combined);
  }
};
function renderRedactedPrefix(text2, cut, hits) {
  let output = "";
  let cursor = 0;
  for (const hit of hits) {
    if (hit.end > cut)
      break;
    output += text2.slice(cursor, hit.start);
    output += `[REDACTED:${hit.label}]`;
    cursor = hit.end;
  }
  output += text2.slice(cursor, cut);
  return output;
}
function createVaultEntry(label, value) {
  if (value.length < MIN_REGISTERED_SECRET_LENGTH)
    return { label, variants: [] };
  return { label, variants: secretVariants(value) };
}
function secretVariants(secret) {
  const variants = /* @__PURE__ */ new Set();
  const add = (value) => {
    if (value.length >= MIN_REGISTERED_SECRET_LENGTH)
      variants.add(value);
  };
  const base64 = Buffer2.from(secret, "utf8").toString("base64");
  const base64Url = Buffer2.from(secret, "utf8").toString("base64url");
  const url = encodeURIComponent(secret);
  const urlBase64 = encodeURIComponent(base64);
  const urlBase64Url = encodeURIComponent(base64Url);
  add(secret);
  add(base64);
  add(base64Url);
  add(base64.replaceAll("+", "-").replaceAll("/", "_"));
  add(url);
  add(url.toLowerCase());
  add(urlBase64);
  add(urlBase64.toLowerCase());
  add(urlBase64Url);
  add(Buffer2.from(url, "utf8").toString("base64"));
  add(jsonEscape(secret));
  add(jsonEscape(base64));
  add(jsonEscape(url));
  return [...variants].sort((left, right) => right.length - left.length);
}
function jsonEscape(value) {
  return JSON.stringify(value).slice(1, -1);
}
function resolveHits(hits) {
  const sorted = [...hits].sort((left, right) => {
    if (left.start !== right.start)
      return left.start - right.start;
    const lengthDelta = right.end - right.start - (left.end - left.start);
    if (lengthDelta !== 0)
      return lengthDelta;
    if (left.source !== right.source)
      return left.source === "vault" ? -1 : 1;
    return left.label.localeCompare(right.label);
  });
  const chosen = [];
  let cursor = 0;
  for (const hit of sorted) {
    if (hit.start < cursor || hit.end <= hit.start)
      continue;
    chosen.push(hit);
    cursor = hit.end;
  }
  return chosen;
}

// ../../packages/shared-contracts/dist/telemetry/logger.js
var UNSET_TRACE_ID = "0".repeat(32);
var UNSET_SPAN_ID = "0".repeat(16);

// ../../packages/shared-contracts/dist/telemetry/sink.js
var DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024;
var FLUSH_THRESHOLD_BYTES = 64 * 1024;

// ../../packages/shared-contracts/dist/swarm-events.js
var SWARM_PHASES = ["discovery", "spec", "architecture", "planning", "build"];
var SWARM_WORKER_STATUSES = ["arriving", "idle", "working", "waiting", "done", "error", "sleeping"];
var SWARM_ACTION_VERBS = ["Read", "Write", "Edit", "Run", "Test", "Search", "Think", "Ask", "Plan"];
var SWARM_CONTEXT_KINDS = ["discovery", "spec", "architecture", "decision", "code", "file"];
var SWARM_WORKER_ROLES = ["discovery", "spec", "architect", "planner", "builder", "tester"];
var SWARM_THREAD_STATUSES = ["moving", "done", "waiting", "failed"];
var SWARM_BOARD_POST_KINDS = ["brief", "report", "question", "error", "answer"];
var SWARM_HUE_SLOTS = 10;
var SWARM_TEXT_MAX_CHARS = 1e6;
var idText = external_exports.string().min(1).max(256);
var bodyText = external_exports.string().max(SWARM_TEXT_MAX_CHARS);
var shortText = external_exports.string().max(4096);
var wallClock = external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
var unitFraction = external_exports.number().min(0).max(1);
var count = external_exports.number().int().nonnegative().max(1e6);
var lifetimeCount = external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
var PhaseInfoSchema = external_exports.object({
  phase: external_exports.enum(SWARM_PHASES),
  title: shortText
});
var ThreadInfoSchema = external_exports.object({
  id: idText,
  title: shortText,
  phase: external_exports.enum(SWARM_PHASES),
  status: external_exports.enum(SWARM_THREAD_STATUSES),
  description: bodyText,
  done: count,
  total: count
});
var WorkerInfoSchema = external_exports.object({
  id: idText,
  handle: external_exports.string().min(1).max(64),
  hueSlot: external_exports.number().int().min(0).max(SWARM_HUE_SLOTS - 1),
  role: external_exports.enum(SWARM_WORKER_ROLES),
  model: external_exports.string().min(1).max(256),
  threadId: idText.nullable()
});
var ContextItemSummarySchema = external_exports.object({
  id: idText,
  kind: external_exports.enum(SWARM_CONTEXT_KINDS),
  title: shortText,
  tokens: count,
  updatedAt: wallClock
});
var BoardPostSchema = external_exports.object({
  seq: count,
  from: idText,
  to: external_exports.array(idText).max(64),
  body: bodyText,
  kind: external_exports.enum(SWARM_BOARD_POST_KINDS)
});
var at = wallClock;
var SwarmEventObjectSchemas = {
  "swarm.started": external_exports.object({
    t: external_exports.literal("swarm.started"),
    at,
    goal: external_exports.object({ title: shortText, summary: bodyText }),
    phases: external_exports.array(PhaseInfoSchema).max(16)
  }),
  "thread.upserted": external_exports.object({ t: external_exports.literal("thread.upserted"), at, thread: ThreadInfoSchema }),
  "worker.spawned": external_exports.object({ t: external_exports.literal("worker.spawned"), at, worker: WorkerInfoSchema }),
  "worker.status": external_exports.object({ t: external_exports.literal("worker.status"), at, id: idText, status: external_exports.enum(SWARM_WORKER_STATUSES) }),
  "worker.action": external_exports.object({
    t: external_exports.literal("worker.action"),
    at,
    id: idText,
    verb: external_exports.enum(SWARM_ACTION_VERBS),
    object: bodyText
  }),
  "context.request": external_exports.object({
    t: external_exports.literal("context.request"),
    at,
    id: idText,
    topic: shortText,
    requestId: idText
  }),
  "context.deliver": external_exports.object({
    t: external_exports.literal("context.deliver"),
    at,
    id: idText,
    requestId: idText,
    itemIds: external_exports.array(idText).max(256),
    kind: external_exports.enum(SWARM_CONTEXT_KINDS)
  }),
  "context.updated": external_exports.object({
    t: external_exports.literal("context.updated"),
    at,
    fill: unitFraction,
    items: external_exports.array(ContextItemSummarySchema).max(1e4),
    readiness: external_exports.object({ settled: external_exports.number().int().min(0), total: external_exports.number().int().min(0) }).optional()
  }),
  "board.post": external_exports.object({ t: external_exports.literal("board.post"), at, post: BoardPostSchema }),
  "task.completed": external_exports.object({
    t: external_exports.literal("task.completed"),
    at,
    id: idText,
    taskId: idText,
    summary: bodyText
  }),
  "task.failed": external_exports.object({
    t: external_exports.literal("task.failed"),
    at,
    id: idText,
    taskId: idText,
    error: bodyText,
    retrying: external_exports.boolean()
  }),
  "waiting.on": external_exports.object({
    t: external_exports.literal("waiting.on"),
    at,
    id: idText,
    on: external_exports.union([idText, external_exports.literal("user")]),
    reason: shortText
  }),
  "phase.completed": external_exports.object({ t: external_exports.literal("phase.completed"), at, phase: external_exports.enum(SWARM_PHASES) }),
  "budget.updated": external_exports.object({
    t: external_exports.literal("budget.updated"),
    at,
    usedUsd: external_exports.number().nonnegative().finite(),
    limitUsd: external_exports.number().nonnegative().finite(),
    tokens: lifetimeCount
  }),
  "question.pending": external_exports.object({
    t: external_exports.literal("question.pending"),
    at,
    questionId: idText,
    text: bodyText
  }),
  "worker.removed": external_exports.object({ t: external_exports.literal("worker.removed"), at, id: idText })
};
var SwarmEventSchema = external_exports.discriminatedUnion("t", [
  SwarmEventObjectSchemas["swarm.started"],
  SwarmEventObjectSchemas["thread.upserted"],
  SwarmEventObjectSchemas["worker.spawned"],
  SwarmEventObjectSchemas["worker.status"],
  SwarmEventObjectSchemas["worker.action"],
  SwarmEventObjectSchemas["context.request"],
  SwarmEventObjectSchemas["context.deliver"],
  SwarmEventObjectSchemas["context.updated"],
  SwarmEventObjectSchemas["board.post"],
  SwarmEventObjectSchemas["task.completed"],
  SwarmEventObjectSchemas["task.failed"],
  SwarmEventObjectSchemas["waiting.on"],
  SwarmEventObjectSchemas["phase.completed"],
  SwarmEventObjectSchemas["budget.updated"],
  SwarmEventObjectSchemas["question.pending"],
  SwarmEventObjectSchemas["worker.removed"]
]);
var SwarmEventEnvelopeSchema = external_exports.object({
  seq: external_exports.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  projectId: idText,
  event: SwarmEventSchema
});
var SWARM_EVENTS_SINCE_MAX_LIMIT = 500;
var SwarmEventsSinceParamsSchema = external_exports.object({
  projectId: idText,
  afterSeq: external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  limit: external_exports.number().int().min(1).max(SWARM_EVENTS_SINCE_MAX_LIMIT).default(200)
}).strict();

// ../../packages/shared-contracts/dist/index.js
var CANONICAL_ASSETS = {
  stateSql: "schema/state.sql",
  globalSql: "schema/global.sql",
  telemetrySql: "schema/telemetry.sql",
  codeIndexSql: "schema/code-index.sql",
  queriesSql: "schema/queries.sql",
  inferOrAskSkill: "skills/infer-or-ask/SKILL.md",
  resumeChangerBenchmark: "resume-changer-benchmark.json",
  mergeDiagramsScript: "tools/merge-diagrams.js",
  mermaidLargeConfig: "tools/mermaid-large.json"
};
function repositoryRoot(moduleUrl = __efAt("../../../packages/shared-contracts/dist/index.js")) {
  return path2.resolve(path2.dirname(fileURLToPath(moduleUrl)), "..", "..", "..");
}
function canonicalAssetAbsolute(key, moduleUrl = __efAt("../../../packages/shared-contracts/dist/index.js")) {
  return path2.join(repositoryRoot(moduleUrl), CANONICAL_ASSETS[key]);
}

// ../../packages/db/dist/driver/search-text.js
function registerEfSearchText(db) {
  const udf = (value) => splitSearchText(value);
  if ("registerFunction" in db && typeof db.registerFunction === "function") {
    db.registerFunction("ef_search_text", udf, { deterministic: true });
    return;
  }
  if ("function" in db && typeof db.function === "function") {
    db.function("ef_search_text", { deterministic: true }, udf);
    return;
  }
  throw new TypeError("Target database does not expose registerFunction() or function().");
}

// ../../packages/db/dist/driver/sql.js
var NAMED_PARAMETER = /[:@$][A-Za-z_][A-Za-z0-9_]*/g;
var POSITIONAL_PARAMETER = /\?(?!\d)\d*|\?\d+/g;
function isMemoryLocation(location) {
  const trimmed = location.trim();
  if (trimmed === ":memory:")
    return true;
  const lower = trimmed.toLowerCase();
  if (lower.includes("mode=memory"))
    return true;
  return lower.startsWith("file:") && lower.includes(":memory:");
}
function stripSqlCommentsAndStrings(sql) {
  let out = "";
  let index = 0;
  while (index < sql.length) {
    const char = sql[index] ?? "";
    const next = sql[index + 1] ?? "";
    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end;
      out += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      index = end === -1 ? sql.length : end + 2;
      out += " ";
      continue;
    }
    if (char === "'") {
      index += 1;
      while (index < sql.length) {
        if (sql[index] === "'" && sql[index + 1] === "'") {
          index += 2;
          continue;
        }
        if (sql[index] === "'") {
          index += 1;
          break;
        }
        index += 1;
      }
      out += "''";
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}
function inspectSql(sql) {
  const statements = splitStatements(stripSqlCommentsAndStrings(sql));
  let attach = false;
  let deferredBegin = false;
  let immediateBegin = false;
  for (const statement of statements) {
    const trimmed = statement.trim();
    if (trimmed === "")
      continue;
    if (/\battach\b/i.test(trimmed))
      attach = true;
    const begin = /^\s*begin\b(?:\s+(deferred|immediate|exclusive))?(?:\s+transaction)?\s*$/i.exec(trimmed);
    if (!begin)
      continue;
    const mode = (begin[1] ?? "deferred").toLowerCase();
    if (mode === "immediate" || mode === "exclusive")
      immediateBegin = true;
    else
      deferredBegin = true;
  }
  return { attach, deferredBegin, immediateBegin };
}
function extractSqlParameters(sql) {
  const stripped = stripSqlCommentsAndStrings(sql);
  const named = [];
  const seen = /* @__PURE__ */ new Set();
  for (const match of stripped.matchAll(NAMED_PARAMETER)) {
    const token = match[0];
    if (token === void 0)
      continue;
    const bare = token.slice(1).toLowerCase();
    if (seen.has(bare))
      continue;
    seen.add(bare);
    named.push(token);
  }
  let positional = 0;
  for (const _match of stripped.matchAll(POSITIONAL_PARAMETER)) {
    positional += 1;
    void _match;
  }
  return { named, positional };
}
function bareParameterName(token) {
  return token.replace(/^[:@$]/, "");
}
function bindParameters(sql, params, queryName) {
  const extracted = extractSqlParameters(sql);
  if (extracted.named.length === 0 && extracted.positional === 0) {
    const extra = extraKeys(params);
    if (extra.length > 0) {
      throw new ParameterMismatchError([], [], extra, queryName);
    }
    return void 0;
  }
  if (extracted.named.length > 0) {
    if (isPositionalParams(params)) {
      throw new ParameterMismatchError(extracted.named.map(bareParameterName), extracted.named.map(bareParameterName), [], queryName);
    }
    const named = params === void 0 ? {} : params;
    return normalizeNamedParameters(extracted.named, named, queryName);
  }
  const values = isPositionalParams(params) ? [...params] : [];
  if (values.length !== extracted.positional) {
    throw new ParameterMismatchError(Array.from({ length: extracted.positional }, (_unused, index) => `?${index + 1}`), values.length < extracted.positional ? Array.from({ length: extracted.positional - values.length }, (_unused, index) => `?${values.length + index + 1}`) : [], values.length > extracted.positional ? values.slice(extracted.positional).map((_value, index) => `extra[${index}]`) : [], queryName);
  }
  return values;
}
function parseQueryCatalog(sql) {
  const queries = [];
  const seen = /* @__PURE__ */ new Set();
  for (const block of sql.split(/^-- name: /m).slice(1)) {
    const newline = block.indexOf("\n");
    const name = (newline === -1 ? block : block.slice(0, newline)).trim();
    const body = newline === -1 ? "" : block.slice(newline + 1);
    const statement = body.split(/\r?\n/).filter((line) => !line.trim().startsWith("--")).join("\n").trim().replace(/;\s*$/, "");
    if (name === "") {
      throw new DuplicateQueryNameError("(blank)");
    }
    if (seen.has(name))
      throw new DuplicateQueryNameError(name);
    seen.add(name);
    const params = extractSqlParameters(statement).named.map(bareParameterName);
    queries.push({ name, sql: statement, params });
  }
  return queries;
}
function isMutatingSql(sql) {
  const statements = splitStatements(stripSqlCommentsAndStrings(sql));
  return statements.some((statement) => /^(insert|update|delete|replace|commit)\b/i.test(statement.trim()));
}
function splitStatements(sql) {
  const parts = [];
  let current = "";
  for (const char of sql) {
    if (char === ";") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim() !== "")
    parts.push(current);
  return parts;
}
function normalizeNamedParameters(expectedTokens, params, queryName) {
  const expected = expectedTokens.map(bareParameterName);
  const missing = [];
  const extra = [];
  const usedKeys = /* @__PURE__ */ new Set();
  const bound = {};
  for (const name of expected) {
    const key = findParameterKey(params, name);
    const value = key === void 0 ? void 0 : params[key];
    if (key === void 0 || value === void 0) {
      missing.push(name);
      continue;
    }
    usedKeys.add(key);
    const token = expectedTokens.find((candidate) => bareParameterName(candidate) === name) ?? `:${name}`;
    bound[token] = value;
  }
  for (const key of Object.keys(params)) {
    if (!usedKeys.has(key))
      extra.push(key);
  }
  if (missing.length > 0 || extra.length > 0) {
    throw new ParameterMismatchError(expected, missing, extra.sort(), queryName);
  }
  return bound;
}
function findParameterKey(params, bare) {
  const candidates = [bare, `:${bare}`, `@${bare}`, `$${bare}`];
  return candidates.find((key) => Object.prototype.hasOwnProperty.call(params, key));
}
function extraKeys(params) {
  if (params === void 0)
    return [];
  if (isPositionalParams(params)) {
    return params.length === 0 ? [] : params.map((_value, index) => `extra[${index}]`);
  }
  return Object.keys(params);
}

// ../../packages/db/dist/driver/transactions.js
import { getRandomValues } from "node:crypto";
var DEFAULT_ATTEMPTS = 4;
function runImmediateTx(connection, work, options) {
  if (connection.inImmediateTransaction)
    throw new NestedImmediateTransactionError();
  const maxAttempts = options?.maxAttempts ?? DEFAULT_ATTEMPTS;
  const sleep2 = options?.sleep ?? sleepSync;
  const random = options?.random ?? randomUnit;
  let lastBusy;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return runImmediateOnce(connection, work);
    } catch (error) {
      if (error instanceof ForeignKeyConstraintError)
        throw error;
      if (!isSqliteBusy(error))
        throw error;
      lastBusy = error;
      if (attempt === maxAttempts)
        throw new SqliteBusyError(attempt, error);
      sleep2(jitterMs(random));
    }
  }
  throw new SqliteBusyError(maxAttempts, lastBusy);
}
function runSavepoint(connection, work, options) {
  if (!connection.inImmediateTransaction) {
    return runImmediateTx(connection, () => runSavepoint(connection, work, options));
  }
  const name = savepointName(options?.name);
  connection.exec(`SAVEPOINT ${name}`);
  try {
    const result = work();
    connection.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    rollbackSavepoint(connection, name);
    throw error;
  }
}
function randomUnit() {
  const buffer = new Uint32Array(1);
  getRandomValues(buffer);
  return (buffer[0] ?? 0) / 4294967296;
}
function sleepSync(ms) {
  if (ms <= 0)
    return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function runImmediateOnce(connection, work) {
  connection.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    try {
      connection.exec("COMMIT");
    } catch (commitError) {
      if (isForeignKeyConstraint(commitError)) {
        const diagnostics = readForeignKeyDiagnostics(connection);
        rollbackIfOpen(connection);
        throw new ForeignKeyConstraintError(diagnostics, commitError);
      }
      rollbackIfOpen(connection);
      throw commitError;
    }
    return result;
  } catch (error) {
    if (!(error instanceof ForeignKeyConstraintError))
      rollbackIfOpen(connection);
    throw error;
  }
}
function readForeignKeyDiagnostics(connection) {
  let rows = [];
  try {
    rows = connection.all("PRAGMA foreign_key_check");
  } catch (checkError) {
    const message = checkError instanceof Error ? checkError.message : "";
    void message;
    return [];
  }
  return rows.map((row) => {
    const record = row !== null && typeof row === "object" ? row : {};
    const table = Reflect.get(record, "table");
    const rowid = Reflect.get(record, "rowid");
    const parent = Reflect.get(record, "parent");
    const fkid = Reflect.get(record, "fkid");
    return {
      table: typeof table === "string" ? table : String(table ?? ""),
      rowid: typeof rowid === "number" || typeof rowid === "bigint" ? rowid : null,
      parent: typeof parent === "string" ? parent : String(parent ?? ""),
      fkid: typeof fkid === "number" || typeof fkid === "bigint" ? fkid : null
    };
  });
}
function rollbackIfOpen(connection) {
  if (!connection.inTransaction)
    return;
  connection.exec("ROLLBACK");
}
function rollbackSavepoint(connection, name) {
  if (!connection.inTransaction)
    return;
  connection.exec(`ROLLBACK TO ${name}`);
  connection.exec(`RELEASE ${name}`);
}
var savepointSequence = 0;
function savepointName(requested) {
  if (requested === void 0) {
    savepointSequence += 1;
    return `ef_sp_${savepointSequence}`;
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(requested)) {
    throw new Error(`Savepoint name "${requested}" must be a bare SQL identifier.`);
  }
  return requested;
}
function jitterMs(random) {
  const min = 5;
  const max = 40;
  return min + Math.floor(random() * (max - min + 1));
}

// ../../packages/db/dist/driver/connection.js
var WRITER_PRAGMAS = [
  ["synchronous", 2],
  ["foreign_keys", 1],
  ["busy_timeout", 5e3],
  ["secure_delete", 1],
  ["journal_size_limit", 67108864],
  ["temp_store", 2]
];
function openDatabase(options) {
  const access = options.access ?? "writer";
  const factory = options.backend ?? createNodeSqliteBackend;
  const backend = factory({
    location: options.location,
    readOnly: access === "readonly",
    timeoutMs: 5e3
  });
  try {
    applyConnectionPragmas(backend, options.role, access, options.location);
    const connection = new SqliteDatabase(options.location, options.role, access, backend);
    if (options.role === "state") {
      registerEfSearchText(connection);
    }
    return connection;
  } catch (error) {
    closeQuietly(backend);
    throw error;
  }
}
var SqliteDatabase = class {
  location;
  role;
  access;
  backend;
  #listeners = /* @__PURE__ */ new Set();
  #statements = /* @__PURE__ */ new Set();
  #scheduler;
  #closed = false;
  #immediate = false;
  constructor(location, role, access, backend) {
    this.location = location;
    this.role = role;
    this.access = access;
    this.backend = backend;
  }
  get open() {
    return !this.#closed && this.backend.open;
  }
  get inTransaction() {
    return this.backend.inTransaction;
  }
  get inImmediateTransaction() {
    return this.#immediate && this.backend.inTransaction;
  }
  exec(sql) {
    this.beforeExecute(sql);
    try {
      this.backend.exec(sql);
    } catch (error) {
      throw explainReadOnly(error);
    }
    this.afterExecute(sql);
    if (isMutatingSql(sql))
      this.emitWrite();
  }
  prepare(sql) {
    this.beforeExecute(sql);
    const raw = this.backend.prepare(sql);
    const statement = new TrackedStatement(this, raw);
    this.#statements.add(statement);
    return statement;
  }
  get(sql, params) {
    const statement = this.prepare(sql);
    try {
      return statement.get(params);
    } finally {
      statement.finalize();
    }
  }
  all(sql, params) {
    const statement = this.prepare(sql);
    try {
      return statement.all(params);
    } finally {
      statement.finalize();
    }
  }
  run(sql, params) {
    const statement = this.prepare(sql);
    try {
      return statement.run(params);
    } finally {
      statement.finalize();
    }
  }
  pragma(source) {
    this.assertOpen();
    const sql = /^pragma\b/i.test(source.trim()) ? source.trim() : `PRAGMA ${source.trim()}`;
    if (inspectSql(sql).attach)
      throw new AttachedDatabaseForbiddenError();
    return normalizeCell(this.backend.pragma(sql));
  }
  registerFunction(name, fn, options) {
    this.assertOpen();
    this.backend.registerFunction(name, fn, { deterministic: options?.deterministic ?? false });
  }
  transaction(work, options) {
    return runImmediateTx(this, work, options);
  }
  savepoint(work, options) {
    return runSavepoint(this, work, options);
  }
  addWriteListener(listener) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  attachCheckpointScheduler(scheduler) {
    this.#scheduler = scheduler;
  }
  close(options) {
    if (this.#closed)
      return;
    this.#scheduler?.stop();
    this.#scheduler = void 0;
    for (const statement of this.#statements)
      statement.finalize();
    this.#statements.clear();
    if (!options?.skipCheckpoint && this.access === "writer" && !isMemoryLocation(this.location) && this.backend.open && !this.backend.inTransaction) {
      try {
        this.backend.pragma("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch (checkpointError) {
        closeQuietly(this.backend);
        this.#closed = true;
        throw checkpointError;
      }
    }
    this.backend.close();
    this.#closed = true;
  }
  beforeExecute(sql) {
    this.assertOpen();
    const inspection = inspectSql(sql);
    if (inspection.attach)
      throw new AttachedDatabaseForbiddenError();
    if (inspection.deferredBegin && !this.isQueryOnly())
      throw new DeferredBeginForbiddenError();
    if (inspection.immediateBegin && this.inImmediateTransaction) {
      throw new NestedImmediateTransactionError();
    }
  }
  afterExecute(sql) {
    if (!this.backend.inTransaction) {
      this.#immediate = false;
      return;
    }
    if (inspectSql(sql).immediateBegin)
      this.#immediate = true;
  }
  emitWrite() {
    for (const listener of this.#listeners)
      listener();
  }
  forget(statement) {
    this.#statements.delete(statement);
  }
  assertOpen() {
    if (!this.open)
      throw new ConnectionClosedError();
  }
  isQueryOnly() {
    return pragmaEquals(firstCell(this.backend.pragma("PRAGMA query_only")), 1);
  }
};
var TrackedStatement = class {
  connection;
  raw;
  #finalized = false;
  constructor(connection, raw) {
    this.connection = connection;
    this.raw = raw;
  }
  get sql() {
    return this.raw.sql;
  }
  get(params) {
    return normalizeCell(this.invoke("get", params));
  }
  all(params) {
    const rows = this.invoke("all", params);
    return Array.isArray(rows) ? rows.map((row) => normalizeCell(row)) : [];
  }
  run(params) {
    const result = this.invoke("run", params);
    this.connection.afterExecute(this.sql);
    const normalized = normalizeRunResult(result);
    if (normalized.changes > 0 || isMutatingSql(this.sql))
      this.connection.emitWrite();
    return normalized;
  }
  iterate(params) {
    this.assertUsable();
    this.connection.beforeExecute(this.sql);
    const bound = bindParameters(this.sql, params);
    const iterator = this.raw.iterate(bound);
    const connection = this.connection;
    const sql = this.sql;
    return {
      [Symbol.iterator]() {
        const inner = iterator[Symbol.iterator]();
        return {
          next() {
            const step = inner.next();
            if (step.done === true)
              connection.afterExecute(sql);
            return step.done === true ? step : { done: false, value: normalizeCell(step.value) };
          }
        };
      }
    };
  }
  finalize() {
    if (this.#finalized)
      return;
    this.#finalized = true;
    this.raw.dispose();
    this.connection.forget(this);
  }
  invoke(method, params) {
    this.assertUsable();
    this.connection.beforeExecute(this.sql);
    const bound = bindParameters(this.sql, params);
    try {
      const result = this.raw[method](bound);
      if (method !== "run") {
        this.connection.afterExecute(this.sql);
        if (isMutatingSql(this.sql))
          this.connection.emitWrite();
      }
      return result;
    } catch (error) {
      this.connection.afterExecute(this.sql);
      throw explainReadOnly(error);
    }
  }
  assertUsable() {
    if (!this.connection.open)
      throw new ConnectionClosedError();
    if (this.#finalized)
      throw new StatementFinalizedError();
  }
};
function explainReadOnly(error) {
  if (error instanceof Error && /^attempt to write a readonly database/i.test(error.message)) {
    error.message = `This project cannot be saved to right now: another EF window has it open, or its file is read-only. Close the other window, or remove the read-only setting, then try again. (${error.message})`;
  }
  return error;
}
function applyConnectionPragmas(backend, role, access, location) {
  if (access === "readonly") {
    backend.exec("PRAGMA query_only = ON");
    backend.exec("PRAGMA foreign_keys = ON");
    expectPragma(backend, "query_only", 1);
    expectPragma(backend, "foreign_keys", 1);
    return;
  }
  const reported = firstCell(backend.pragma("PRAGMA journal_mode = WAL"));
  const persisted = firstCell(backend.pragma("PRAGMA journal_mode"));
  const mode = String(persisted ?? reported ?? "").toLowerCase();
  if (!isMemoryLocation(location) && mode !== "wal") {
    throw new WalModeRequiredError(location, mode === "" ? "(empty)" : mode);
  }
  if (role === "state" || role === "global") {
    backend.exec("PRAGMA synchronous = FULL");
    backend.exec("PRAGMA foreign_keys = ON");
    backend.exec("PRAGMA busy_timeout = 5000");
    backend.exec("PRAGMA secure_delete = ON");
    backend.exec("PRAGMA journal_size_limit = 67108864");
    backend.exec("PRAGMA temp_store = MEMORY");
    for (const [name, expected] of WRITER_PRAGMAS)
      expectPragma(backend, name, expected);
    if (!isMemoryLocation(location))
      expectPragma(backend, "journal_mode", "wal");
    return;
  }
  backend.exec("PRAGMA synchronous = NORMAL");
  backend.exec("PRAGMA foreign_keys = ON");
  backend.exec("PRAGMA busy_timeout = 5000");
  expectPragma(backend, "synchronous", 1);
  expectPragma(backend, "foreign_keys", 1);
  expectPragma(backend, "busy_timeout", 5e3);
  if (!isMemoryLocation(location))
    expectPragma(backend, "journal_mode", "wal");
}
function expectPragma(backend, name, expected) {
  const actual = firstCell(backend.pragma(`PRAGMA ${name}`));
  if (!pragmaEquals(actual, expected))
    throw new PragmaMismatchError(name, expected, actual);
}
function closeQuietly(backend) {
  try {
    backend.close();
  } catch (closeError) {
    const message = closeError instanceof Error ? closeError.message : "";
    void message;
  }
}

// ../../packages/db/dist/driver/query-catalog.js
import { existsSync, readFileSync } from "node:fs";
import path3 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var SQL_ASSET_FILENAMES = {
  stateSql: "state.sql",
  globalSql: "global.sql",
  telemetrySql: "telemetry.sql",
  codeIndexSql: "code-index.sql",
  queriesSql: "queries.sql"
};
var cachedNamedQueries;
function resolveCanonicalSqlAsset(key) {
  const monorepoPath = canonicalAssetAbsolute(key);
  if (existsSync(monorepoPath))
    return monorepoPath;
  const filename = SQL_ASSET_FILENAMES[key];
  const moduleDir = path3.dirname(fileURLToPath2(__efAt("../../../packages/db/dist/driver/query-catalog.js")));
  const candidates = [
    path3.resolve(moduleDir, "..", "schema", filename),
    path3.resolve(moduleDir, "..", "..", "schema", filename)
  ];
  const resourcesPath = Reflect.get(process, "resourcesPath");
  if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
    candidates.push(path3.join(resourcesPath, "schema", filename));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate))
      return candidate;
  }
  throw new Error(`Unable to locate canonical SQL asset schema/${filename}.`);
}
function loadCanonicalSqlAsset(key) {
  return readFileSync(resolveCanonicalSqlAsset(key), "utf8");
}
function loadNamedQueries(source) {
  if (source === void 0 && cachedNamedQueries !== void 0) {
    return cachedNamedQueries;
  }
  const queries = parseQueryCatalog(readQuerySql(source));
  const map = new Map(queries.map((query) => [query.name, query.sql]));
  if (source === void 0)
    cachedNamedQueries = map;
  return map;
}
function lookupNamedQuery(name, source) {
  const sql = loadNamedQueries(source).get(name);
  if (sql === void 0)
    throw new UnknownQueryError(name);
  return sql;
}
function readQuerySql(source) {
  if (source === void 0)
    return loadCanonicalSqlAsset("queriesSql");
  if (source.includes("-- name:"))
    return source;
  return readFileSync(source, "utf8");
}

// ../../packages/db/dist/driver/wal-checkpoint.js
var DEFAULT_RESTART_WAL_BYTES = 64 * 1024 * 1024;
var DEFAULT_DAILY_IDLE_MS = 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/driver/reader-pool.js
import { Worker } from "node:worker_threads";
var READER_TIMEOUT_LIMITS = {
  ui: 200,
  export: 2e3
};
var WORKER_SOURCE = [
  '"use strict";',
  'const { parentPort, workerData } = require("node:worker_threads");',
  'const { DatabaseSync } = require("node:sqlite");',
  "function fallbackSplit(value) {",
  '  if (!value) return "";',
  '  const original = typeof value === "string" ? value : String(value);',
  "  const extra = original",
  '    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")',
  '    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")',
  '    .replace(/[_\\-./:]+/g, " ");',
  '  return original + " " + extra;',
  "}",
  "function resolveSplit() {",
  '  if (typeof workerData.searchSource !== "string") return fallbackSplit;',
  "  try {",
  '    const compiled = Function("\\"use strict\\"; return (" + workerData.searchSource + ");")();',
  '    return typeof compiled === "function" ? compiled : fallbackSplit;',
  "  } catch (compileError) {",
  "    return fallbackSplit;",
  "  }",
  "}",
  "function sleep(ms) {",
  "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
  "}",
  "function openDatabase() {",
  "  const delays = [0, 20, 50, 100, 200, 400, 800];",
  "  let last;",
  "  for (const delay of delays) {",
  "    if (delay > 0) sleep(delay);",
  "    try {",
  "      return new DatabaseSync(workerData.location, {",
  "        readOnly: true,",
  "        timeout: 0,",
  "        readBigInts: true,",
  "        defensive: true,",
  "        limits: { attach: 0 },",
  "      });",
  "    } catch (error) {",
  "      last = error;",
  '      const message = error && error.message ? String(error.message) : "";',
  "      if (!/busy|locked|perm|access|unable to open/i.test(message)) throw error;",
  "    }",
  "  }",
  "  throw last;",
  "}",
  "function normalize(value) {",
  '  if (typeof value === "bigint") {',
  "    const max = BigInt(Number.MAX_SAFE_INTEGER);",
  "    const min = BigInt(Number.MIN_SAFE_INTEGER);",
  "    return value <= max && value >= min ? Number(value) : value;",
  "  }",
  "  if (Array.isArray(value)) return value.map(normalize);",
  '  if (value && typeof value === "object" && !(value instanceof Uint8Array)) {',
  "    const plain = {};",
  "    for (const key of Object.keys(value)) plain[key] = normalize(value[key]);",
  "    return plain;",
  "  }",
  "  return value;",
  "}",
  "function bind(statement, params) {",
  "  if (params == null) return statement.iterate();",
  "  if (Array.isArray(params)) return statement.iterate(...params);",
  "  return statement.iterate(params);",
  "}",
  "let db;",
  "try {",
  "  db = openDatabase();",
  '  db.exec("PRAGMA query_only = ON");',
  '  db.exec("PRAGMA foreign_keys = ON");',
  '  if (workerData.role === "state") {',
  "    const splitSearchText = resolveSplit();",
  '    db.function("ef_search_text", { deterministic: true }, (value) => splitSearchText(value));',
  "  }",
  '  parentPort.postMessage({ type: "ready" });',
  "} catch (initError) {",
  "  try { if (db && db.isOpen) db.close(); } catch (closeError) { void closeError; }",
  '  parentPort.postMessage({ type: "fatal", message: initError && initError.message ? String(initError.message) : String(initError) });',
  "  process.exit(1);",
  "}",
  'parentPort.on("message", (message) => {',
  '  if (!message || message.type === "close") {',
  "    try { db.close(); } catch (closeError) { void closeError; }",
  "    process.exit(0);",
  "  }",
  '  if (message.type !== "query") return;',
  "  const deadline = performance.now() + Number(message.timeoutMs);",
  "  let failed = null;",
  "  let rows = [];",
  "  try {",
  '    db.exec("BEGIN");',
  "    const statement = db.prepare(message.sql);",
  "    statement.setReadBigInts(true);",
  "    const iterator = bind(statement, message.params);",
  "    for (const row of iterator) {",
  "      if (performance.now() >= deadline) {",
  '        if (typeof iterator.return === "function") iterator.return();',
  '        const timeout = new Error("reader time budget exceeded");',
  '        timeout.code = "READER_TIMEOUT";',
  "        throw timeout;",
  "      }",
  "      rows.push(normalize(row));",
  "    }",
  "    const dispose = statement[Symbol.dispose];",
  '    if (typeof dispose === "function") dispose.call(statement);',
  "  } catch (error) {",
  "    failed = error;",
  "    rows = [];",
  "  } finally {",
  "    try {",
  '      if (db.isTransaction) db.exec("ROLLBACK");',
  "    } catch (rollbackError) {",
  "      if (!failed) failed = rollbackError;",
  "    }",
  "  }",
  "  if (failed) {",
  "    parentPort.postMessage({",
  "      id: message.id,",
  "      ok: false,",
  '      timeout: failed.code === "READER_TIMEOUT",',
  "      message: failed.message ? String(failed.message) : String(failed),",
  "      code: failed.code,",
  "      errcode: failed.errcode,",
  "    });",
  "    return;",
  "  }",
  "  parentPort.postMessage({ id: message.id, ok: true, rows });",
  "});",
  ""
].join("\n");
var WorkerReaderPool = class {
  #location;
  #role;
  #size;
  #searchSource;
  #slots = [];
  #waiters = [];
  #replacing = 0;
  #nextId = 0;
  #closed = false;
  #opening;
  constructor(options) {
    if (isMemoryLocation(options.location)) {
      throw new ReaderBudgetError("WorkerReaderPool requires a file-backed database so each worker can open its own connection.");
    }
    this.#location = options.location;
    this.#role = options.role;
    this.#searchSource = splitSearchText.toString();
    const size = options.size ?? 2;
    if (!Number.isInteger(size) || size < 1) {
      throw new ReaderBudgetError("WorkerReaderPool size must be a positive integer.");
    }
    this.#size = size;
    if (!options.lazy) {
      this.warmup().catch(() => void 0);
    }
  }
  get location() {
    return this.#location;
  }
  get role() {
    return this.#role;
  }
  get closed() {
    return this.#closed;
  }
  warmup() {
    if (this.#closed) {
      return Promise.reject(new ReaderBudgetError("WorkerReaderPool is closed."));
    }
    if (this.#opening === void 0) {
      this.#opening = this.#open();
    }
    return this.#opening;
  }
  async #open() {
    const results = await Promise.allSettled(Array.from({ length: this.#size }, () => this.#spawn()));
    const slots = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const failed = results.find((result) => result.status === "rejected");
    if (failed !== void 0) {
      await Promise.all(slots.map((slot) => slot.worker.terminate()));
      this.#opening = void 0;
      throw failed.reason;
    }
    this.#slots = slots;
  }
  async query(input2) {
    assertBudget(input2);
    if (inspectSql(input2.sql).attach)
      throw new AttachedDatabaseForbiddenError();
    const params = bindParameters(input2.sql, input2.params);
    if (this.#closed)
      throw new ReaderBudgetError("WorkerReaderPool is closed.");
    await this.warmup();
    if (this.#closed)
      throw new ReaderBudgetError("WorkerReaderPool is closed.");
    const slot = await this.#acquire();
    const id = this.#nextId + 1;
    this.#nextId = id;
    const pending = waitForResponse(slot, id, input2.timeoutMs);
    slot.worker.postMessage({
      type: "query",
      id,
      sql: input2.sql,
      params: params ?? null,
      timeoutMs: input2.timeoutMs
    });
    try {
      const response = await pending;
      if (response.timeout) {
        this.#recycle(slot);
        throw new ReaderTimeoutError(input2.timeoutMs, input2.class);
      }
      if (response.ok !== true) {
        this.#release(slot);
        throw new Error(response.message ?? "Reader query failed.");
      }
      this.#release(slot);
      return response.rows ?? [];
    } catch (error) {
      if (error instanceof ReaderTimeoutError)
        throw error;
      if (isParentTimeout(error)) {
        this.#recycle(slot);
        throw new ReaderTimeoutError(input2.timeoutMs, input2.class);
      }
      this.#recycle(slot);
      throw error;
    }
  }
  async close() {
    if (this.#closed)
      return;
    this.#closed = true;
    if (this.#opening !== void 0) {
      try {
        await this.#opening;
      } catch (openError) {
        const message = openError instanceof Error ? openError.message : "";
        void message;
      }
    }
    this.#failWaiters(new ReaderBudgetError("WorkerReaderPool is closed."));
    const workers = this.#slots.map((slot) => slot.worker);
    for (const slot of this.#slots)
      slot.dead = true;
    for (const worker of workers) {
      try {
        worker.postMessage({ type: "close" });
      } catch (postError) {
        const message = postError instanceof Error ? postError.message : "";
        void message;
      }
    }
    await Promise.all(workers.map(async (worker) => {
      const exited = onceExit(worker);
      const timedOut = sleep(500).then(() => worker.terminate());
      await Promise.race([exited, timedOut]);
    }));
  }
  drainAndClose(_timeoutMs) {
    void _timeoutMs;
    return this.close();
  }
  #spawn() {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        location: this.#location,
        role: this.#role,
        searchSource: this.#searchSource
      }
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        void worker.terminate();
        reject(new Error("Reader worker did not open the database."));
      }, 5e3);
      const onMessage = (message) => {
        if (message.type === "ready") {
          cleanup();
          resolve({ worker, busy: false, dead: false });
        }
        if (message.type === "fatal") {
          cleanup();
          reject(new Error(message.message ?? "Reader worker failed to open."));
        }
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        clearTimeout(timer);
        worker.off("message", onMessage);
        worker.off("error", onError);
      };
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("error", () => void 0);
    });
  }
  async #acquire() {
    const free = this.#slots.find((slot) => !slot.busy && !slot.dead);
    if (free) {
      free.busy = true;
      return free;
    }
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject });
    });
  }
  #release(slot) {
    if (slot.dead || this.#closed)
      return;
    const waiter = this.#waiters.shift();
    if (waiter) {
      slot.busy = true;
      waiter.resolve(slot);
      return;
    }
    slot.busy = false;
  }
  #recycle(slot) {
    if (!slot.dead) {
      slot.dead = true;
      slot.busy = false;
      void slot.worker.terminate();
    }
    if (this.#closed)
      return;
    this.#replacing += 1;
    const replacement = this.#spawn();
    void replacement.then((fresh) => {
      this.#replacing -= 1;
      const index = this.#slots.indexOf(slot);
      if (index >= 0)
        this.#slots[index] = fresh;
      else
        this.#slots.push(fresh);
      const waiter = this.#waiters.shift();
      if (waiter && !this.#closed) {
        fresh.busy = true;
        waiter.resolve(fresh);
      }
    }).catch((error) => {
      this.#replacing -= 1;
      if (this.#closed || this.#replacing > 0 || this.#slots.some((each) => !each.dead))
        return;
      this.#slots = [];
      this.#opening = void 0;
      this.#failWaiters(error instanceof Error ? error : new Error(String(error)));
    });
  }
  #failWaiters(error) {
    for (const waiter of this.#waiters.splice(0))
      waiter.reject(error);
  }
};
function assertBudget(input2) {
  const limit = READER_TIMEOUT_LIMITS[input2.class];
  if (limit === void 0) {
    throw new ReaderBudgetError('Reader queries must use class "ui" or "export".');
  }
  if (!Number.isInteger(input2.timeoutMs) || input2.timeoutMs < 1 || input2.timeoutMs > limit) {
    throw new ReaderBudgetError(`${input2.class} reads require an explicit timeout from 1 to ${limit} ms. Unbounded reads are forbidden.`);
  }
}
function waitForResponse(slot, id, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(parentTimeout());
    }, timeoutMs + 75);
    const onMessage = (message) => {
      if (message.id !== id)
        return;
      cleanup();
      resolve(message);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`Reader worker exited (${code}) before the query finished.`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      slot.worker.off("exit", onExit);
    };
    slot.worker.on("message", onMessage);
    slot.worker.on("error", onError);
    slot.worker.on("exit", onExit);
  });
}
function parentTimeout() {
  const error = new Error("Reader worker missed its time budget.");
  error.name = "ParentReaderTimeout";
  return error;
}
function isParentTimeout(error) {
  return error instanceof Error && error.name === "ParentReaderTimeout";
}
function onceExit(worker) {
  return new Promise((resolve) => {
    worker.once("exit", () => resolve());
  });
}
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// ../../packages/db/dist/migrations/errors.js
var MigrationRegistryError = class extends Error {
  problems;
  constructor(problems) {
    super(`Migration registry is invalid: ${problems.join("; ")}`);
    this.name = "MigrationRegistryError";
    this.problems = problems;
  }
};
var DatabaseNewerThanAppError = class extends Error {
  dbPath;
  userVersion;
  maxKnownVersion;
  backupPaths;
  constructor(input2) {
    const listed = input2.backupPaths.length === 0 ? "(none in backups/)" : input2.backupPaths.join(", ");
    super(`Database user_version ${input2.userVersion} is newer than this application's max known version ${input2.maxKnownVersion}. Refusing to open or modify "${input2.dbPath}". Pre-migration backups: ${listed}`);
    this.name = "DatabaseNewerThanAppError";
    this.dbPath = input2.dbPath;
    this.userVersion = input2.userVersion;
    this.maxKnownVersion = input2.maxKnownVersion;
    this.backupPaths = input2.backupPaths;
  }
};
var SchemaVersionGapError = class extends Error {
  dbPath;
  userVersion;
  baselineSchemaVersion;
  constructor(dbPath, userVersion, baselineSchemaVersion) {
    super(`Database "${dbPath}" user_version ${userVersion} is below the pinned baseline schema version ${baselineSchemaVersion}, and no contiguous migration covers that gap`);
    this.name = "SchemaVersionGapError";
    this.dbPath = dbPath;
    this.userVersion = userVersion;
    this.baselineSchemaVersion = baselineSchemaVersion;
  }
};
var ReadersActiveError = class extends Error {
  dbPath;
  constructor(message, options) {
    super(message, options?.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "ReadersActiveError";
    this.dbPath = options?.dbPath;
  }
};
var WorkNotParkedError = class extends Error {
  dbPath;
  activeWork;
  constructor(dbPath, activeWork) {
    super(`Project work is not parked on "${dbPath}": ${activeWork.join(", ")}`);
    this.name = "WorkNotParkedError";
    this.dbPath = dbPath;
    this.activeWork = activeWork;
  }
};
var InsufficientDiskSpaceError = class extends Error {
  bytesNeeded;
  bytesAvailable;
  dbPath;
  constructor(input2) {
    super(`Not enough disk space for the pre-migration VACUUM INTO backup of "${input2.dbPath}": need exactly ${input2.bytesNeeded} bytes (used pages \xD7 page size), ${input2.bytesAvailable} available. The live database was not modified`);
    this.name = "InsufficientDiskSpaceError";
    this.dbPath = input2.dbPath;
    this.bytesNeeded = input2.bytesNeeded;
    this.bytesAvailable = input2.bytesAvailable;
  }
};
var BackupVerificationError = class extends Error {
  backupPath;
  constructor(backupPath, detail, options) {
    super(`Pre-migration backup "${backupPath}" failed verification: ${detail}`, options?.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "BackupVerificationError";
    this.backupPath = backupPath;
  }
};
var ForeignKeyIntegrityError = class extends Error {
  rows;
  constructor(rows) {
    super(`PRAGMA foreign_key_check returned ${rows.length} row(s); rebuild aborted`);
    this.name = "ForeignKeyIntegrityError";
    this.rows = rows;
  }
};
var IntegrityCheckError = class extends Error {
  failures;
  constructor(failures) {
    super(`PRAGMA quick_check failed: ${failures.join("; ")}`);
    this.name = "IntegrityCheckError";
    this.failures = failures;
  }
};
var SchemaInvariantError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SchemaInvariantError";
  }
};
var SearchIndexDriftError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SearchIndexDriftError";
  }
};
var RebuildContractError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "RebuildContractError";
  }
};
var MigrationFailedError = class extends Error {
  backupPath;
  restored;
  constructor(message, input2) {
    super(message, { cause: input2.cause });
    this.name = "MigrationFailedError";
    this.backupPath = input2.backupPath;
    this.restored = input2.restored;
  }
};

// ../../packages/db/dist/migrations/v2.js
var STEERING_ROUTER_SQL = `
CREATE TABLE IF NOT EXISTS user_messages (
  msg_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL,
  text TEXT NOT NULL,
  draft_id TEXT,
  input_started_at INTEGER,
  focus_json TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  explicit_action_json TEXT,
  confirmation_required INTEGER NOT NULL DEFAULT 0 CHECK (confirmation_required IN (0,1)),
  status TEXT NOT NULL CHECK (status IN ('QUEUED','ROUTING','EXECUTING','DONE','AWAITING_CLARIFICATION')),
  fast_path INTEGER NOT NULL DEFAULT 0 CHECK (fast_path IN (0,1)),
  router_invoked INTEGER NOT NULL DEFAULT 0 CHECK (router_invoked IN (0,1)),
  provider_calls INTEGER NOT NULL DEFAULT 0,
  fast_path_ms REAL,
  clarification_json TEXT
);

CREATE INDEX IF NOT EXISTS user_messages_status ON user_messages(status, msg_seq);

CREATE TABLE IF NOT EXISTS message_clauses (
  message_id TEXT NOT NULL,
  clause_id TEXT NOT NULL,
  clause_index INTEGER NOT NULL,
  execution_index INTEGER NOT NULL,
  clause_text TEXT NOT NULL,
  span_start INTEGER NOT NULL,
  span_end INTEGER NOT NULL,
  intent_type TEXT NOT NULL,
  router_intent TEXT NOT NULL,
  target_ids_json TEXT NOT NULL,
  confidence TEXT NOT NULL,
  alternate_readings_json TEXT NOT NULL,
  needs_clarification INTEGER NOT NULL CHECK (needs_clarification IN (0,1)),
  router_confidence REAL NOT NULL,
  options_version INTEGER,
  depends_on_json TEXT NOT NULL,
  control_kind TEXT,
  card_decision TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING','DISPATCHED','DONE','AWAITING_CLARIFICATION')),
  result_detail TEXT,
  PRIMARY KEY (message_id, clause_id)
);

CREATE INDEX IF NOT EXISTS message_clauses_order ON message_clauses(message_id, execution_index);

CREATE TABLE IF NOT EXISTS input_focus_snapshots (
  draft_id TEXT PRIMARY KEY,
  captured_at INTEGER NOT NULL,
  focus_json TEXT NOT NULL,
  live_focus_json TEXT NOT NULL,
  confirmation_required INTEGER NOT NULL DEFAULT 0 CHECK (confirmation_required IN (0,1))
);
`;
var STEERING_HOLDS_SQL = `
CREATE TABLE IF NOT EXISTS hold_reason_details (
  task TEXT NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  reason_type TEXT NOT NULL,
  reason_ref_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('HARD_HOLD', 'SOFT_HOLD')),
  quarantine INTEGER NOT NULL CHECK (quarantine IN (0, 1)),
  explanation TEXT NOT NULL,
  message_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (task, reason, source)
);

CREATE TABLE IF NOT EXISTS task_checkpoints (
  task TEXT PRIMARY KEY,
  feature TEXT NOT NULL,
  label TEXT NOT NULL,
  progress REAL NOT NULL,
  state TEXT NOT NULL,
  slice_sha256 TEXT NOT NULL,
  brief_text TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  session_ref TEXT NOT NULL,
  step INTEGER NOT NULL,
  wip_json TEXT NOT NULL,
  critical_path INTEGER NOT NULL CHECK (critical_path IN (0, 1))
);

CREATE TABLE IF NOT EXISTS feature_heads (
  feature TEXT PRIMARY KEY,
  commit_sha TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ambiguous_readings (
  message_id TEXT NOT NULL,
  reading_id TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  label TEXT NOT NULL,
  change_kind TEXT NOT NULL,
  delta_text TEXT NOT NULL,
  replacement_brief TEXT,
  contradicted_json TEXT NOT NULL,
  targets_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  message_text TEXT NOT NULL,
  PRIMARY KEY (message_id, reading_id)
);

CREATE TABLE IF NOT EXISTS hold_reading_hits (
  message_id TEXT NOT NULL,
  task TEXT NOT NULL,
  reading_id TEXT NOT NULL,
  PRIMARY KEY (message_id, task, reading_id)
);

CREATE TABLE IF NOT EXISTS clarification_cards (
  message_id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  subject TEXT NOT NULL,
  options_json TEXT NOT NULL,
  affected_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved'))
);

CREATE TABLE IF NOT EXISTS quarantined_candidates (
  task TEXT PRIMARY KEY,
  commit_sha TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  attempt TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submission_pending', 'discarded', 'landed', 'reverify_failed'))
);

CREATE TABLE IF NOT EXISTS ambiguity_reminders (
  message_id TEXT PRIMARY KEY,
  surfaced_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  auto_guessed INTEGER NOT NULL CHECK (auto_guessed = 0)
);
`;
var STATE_V2_MIGRATION_NAME = "state-v2-edge-types-and-tables";
var CODE_INDEX_V2_MIGRATION_NAME = "code-index-v2-module-cards";
var CODE_INDEX_BASELINE_NAME = "code-index-schema-v1";
var SCHEMA_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('additive','rebuild','data')),
  app_version TEXT NOT NULL,
  applied_at INTEGER NOT NULL
) STRICT
`;
var STATE_V2_SQL = `
INSERT OR IGNORE INTO edge_types(type, invalidates) VALUES
  ('expands', 1),
  ('contradicts', 1),
  ('informs', 1),
  ('waits_on', 0);

CREATE TABLE IF NOT EXISTS canvas_layout (
  node_id TEXT NOT NULL REFERENCES nodes(id),
  view_level INTEGER NOT NULL CHECK (view_level BETWEEN 1 AND 4),
  x REAL NOT NULL,
  y REAL NOT NULL,
  pinned_by_user INTEGER NOT NULL CHECK (pinned_by_user IN (0, 1)),
  PRIMARY KEY (node_id, view_level)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS investigations (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN (
    'INTAKE',
    'CLEAN_REPRO',
    'QUARANTINED_LOCALIZE',
    'PROVEN_MINIMAL_FLIP_ROOT_CAUSE',
    'SCOPED_FIX',
    'PERMANENT_REPRO_AND_MECHANISM_TESTS'
  )),
  symptom_summary TEXT NOT NULL DEFAULT '',
  repro_command TEXT,
  hypothesis_ledger TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(hypothesis_ledger)),
  root_cause TEXT,
  symptom_card_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(symptom_card_json)),
  repro_script_json TEXT CHECK (repro_script_json IS NULL OR json_valid(repro_script_json)),
  proven_root_cause TEXT CHECK (proven_root_cause IS NULL OR json_valid(proven_root_cause)),
  surgical_fix_json TEXT CHECK (surgical_fix_json IS NULL OR json_valid(surgical_fix_json)),
  permanent_tests_json TEXT CHECK (permanent_tests_json IS NULL OR json_valid(permanent_tests_json)),
  receipt_json TEXT CHECK (receipt_json IS NULL OR json_valid(receipt_json)),
  repro_attempts INTEGER NOT NULL DEFAULT 0,
  repro_started_at INTEGER,
  escalation_message TEXT,
  instrumentation_only INTEGER NOT NULL DEFAULT 0 CHECK (instrumentation_only IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sweep_symbol_maps (
  sweep_id TEXT NOT NULL,
  old_path TEXT NOT NULL,
  new_path TEXT NOT NULL,
  old_symbol TEXT NOT NULL,
  new_symbol TEXT NOT NULL,
  persisted_exclusions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(persisted_exclusions)),
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (sweep_id, old_path, old_symbol)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS stop_events (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('budget_100','window_exhausted','user_stop','disk_red')),
  occurred_at INTEGER NOT NULL,
  checkpoint_shas TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(checkpoint_shas)),
  recovery_option TEXT
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS id_sequences (
  name TEXT PRIMARY KEY,
  next INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS handoff_artifacts (
  handoff_id TEXT PRIMARY KEY,
  from_role TEXT NOT NULL,
  to_role TEXT NOT NULL,
  from_task_id TEXT NOT NULL,
  to_task_id TEXT NOT NULL,
  artifact_type TEXT NOT NULL,
  pinned_base_commit_sha TEXT NOT NULL,
  pinned_slice_sha256 TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  blob_sha256 TEXT NOT NULL,
  blob_bytes INTEGER NOT NULL,
  prior_handoff_id TEXT REFERENCES handoff_artifacts(handoff_id),
  supersedes TEXT REFERENCES handoff_artifacts(handoff_id),
  superseded_by TEXT REFERENCES handoff_artifacts(handoff_id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS active_attempts (
  attempt_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  pinned_base_commit_sha TEXT NOT NULL,
  pinned_slice_sha256 TEXT NOT NULL,
  bound_handoff_id TEXT NOT NULL REFERENCES handoff_artifacts(handoff_id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS role_mailbox (
  mailbox_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target_role TEXT NOT NULL,
  target_owner_task_id TEXT NOT NULL,
  contract_id TEXT NOT NULL,
  question_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'escalated')),
  resolution_json TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  escalated_to TEXT,
  owner_turns INTEGER NOT NULL,
  dedup_key TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS role_mailbox_open_dedup
  ON role_mailbox(dedup_key) WHERE status = 'open';

CREATE INDEX IF NOT EXISTS role_mailbox_role ON role_mailbox(target_role, status);

CREATE TABLE IF NOT EXISTS mailbox_waiters (
  mailbox_id TEXT NOT NULL REFERENCES role_mailbox(mailbox_id),
  waiter_task_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (mailbox_id, waiter_task_id)
) STRICT;

CREATE TABLE IF NOT EXISTS mailbox_wakes (
  wake_id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  waiter_task_id TEXT NOT NULL,
  resolution_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS handoff_watches (
  handoff_id TEXT NOT NULL REFERENCES handoff_artifacts(handoff_id),
  task_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (handoff_id, task_id)
) STRICT;

CREATE TABLE IF NOT EXISTS handoff_wakes (
  wake_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  previous_handoff_id TEXT NOT NULL,
  fresh_handoff_id TEXT NOT NULL,
  fresh_base_sha TEXT NOT NULL,
  fresh_slice_sha TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS wait_graph_deadlock_breaks (
  break_id TEXT PRIMARY KEY,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  cycle_json TEXT NOT NULL,
  escalated_to TEXT NOT NULL,
  notified_roles_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS escalation_notices (
  notice_id TEXT PRIMARY KEY,
  target_role TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS role_claims (
  claim_id TEXT PRIMARY KEY,
  target_role TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS feature_coordination (
  feature_id TEXT PRIMARY KEY,
  feature_slug TEXT NOT NULL,
  wave_id TEXT NOT NULL,
  ref TEXT NOT NULL UNIQUE,
  base_integration_sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  verified_head_sha TEXT NOT NULL,
  pinned_base_commit_sha TEXT NOT NULL,
  active_leaf_slots_json TEXT NOT NULL,
  behind_integration_count INTEGER NOT NULL,
  status TEXT NOT NULL,
  sync_reason TEXT,
  landed_by_task INTEGER,
  lease_holder TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL,
  worktree_path TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS feature_read_sets (
  feature_id TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (feature_id, path)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS feature_write_scopes (
  feature_id TEXT NOT NULL,
  path_prefix TEXT NOT NULL,
  PRIMARY KEY (feature_id, path_prefix)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS feature_turns (
  feature_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  PRIMARY KEY (feature_id, slot_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS feature_worktree_slots (
  slot_id TEXT PRIMARY KEY,
  feature_id TEXT,
  ref TEXT NOT NULL,
  path TEXT NOT NULL,
  role TEXT NOT NULL
) STRICT;
`;
var INTEGRATOR_M3_SQL = `
INSERT OR IGNORE INTO feature_states (state, terminal) VALUES ('UNDONE', 1);

CREATE TABLE IF NOT EXISTS merge_queue_items (
  id               TEXT PRIMARY KEY,
  feature_id       TEXT NOT NULL,
  feature_ref      TEXT NOT NULL,
  priority         INTEGER NOT NULL,
  sequence         INTEGER NOT NULL,
  status           TEXT NOT NULL,
  phase            TEXT NOT NULL,
  enqueued_at      INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  eviction_count   INTEGER NOT NULL DEFAULT 0,
  failure_trace    TEXT NOT NULL DEFAULT '',
  request_json     TEXT NOT NULL,
  merge_sha        TEXT NOT NULL DEFAULT '',
  escalation_json  TEXT NOT NULL DEFAULT '',
  gate_json        TEXT NOT NULL DEFAULT '',
  runtime_state    TEXT NOT NULL DEFAULT 'QUEUED_FOR_MERGE',
  runtime_epoch    INTEGER NOT NULL DEFAULT 0,
  runtime_branch   TEXT NOT NULL DEFAULT '',
  runtime_updated_at INTEGER NOT NULL DEFAULT 0,
  runtime_done_json TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS merge_queue_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS merge_queue_worktrees (
  path       TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ccr_requests (
  id TEXT PRIMARY KEY,
  target_contract_node_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  requesting_task_id TEXT NOT NULL,
  requesting_feature_id TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  queue_state TEXT NOT NULL,
  classification TEXT NOT NULL,
  overridden INTEGER NOT NULL,
  claimed_class TEXT,
  rationale TEXT NOT NULL,
  urgency TEXT NOT NULL,
  owner_task_id TEXT,
  owner_role TEXT NOT NULL,
  owner_commit_sha TEXT,
  woken_task_ids TEXT NOT NULL,
  subscriber_task_ids TEXT NOT NULL,
  ccr_v1 TEXT NOT NULL,
  migration_name TEXT,
  schema_diff TEXT NOT NULL,
  decision_json TEXT,
  owner_task_json TEXT,
  semantic_breaking INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ccr_audit_ledger (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ccr_id TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ccr_wait_edges (
  from_task_id TEXT NOT NULL,
  to_task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ccr_id TEXT,
  PRIMARY KEY (from_task_id, to_task_id, kind)
);

CREATE TABLE IF NOT EXISTS ccr_notices (
  notice_id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_role TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ccr_id_sequences (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS undo_edges (
  src           TEXT NOT NULL,
  type          TEXT NOT NULL,
  dst           TEXT NOT NULL,
  artifact_path TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (src, type, dst, artifact_path)
);

CREATE TABLE IF NOT EXISTS undo_inbox (
  id          TEXT PRIMARY KEY,
  feature_id  TEXT NOT NULL,
  exclusive   INTEGER NOT NULL,
  status      TEXT NOT NULL,
  text        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS undo_workers (
  id          TEXT PRIMARY KEY,
  feature_id  TEXT NOT NULL,
  pid         INTEGER NOT NULL,
  halted      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS undo_ownership (
  path              TEXT PRIMARY KEY,
  owner_feature_id  TEXT NOT NULL,
  previous_owner    TEXT NOT NULL,
  transferred_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quarantined_tests (
  test_id TEXT NOT NULL,
  file_path TEXT,
  error_fingerprint TEXT,
  baseline_commit_sha TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('known_failing', 'baseline_flaky')),
  PRIMARY KEY (baseline_commit_sha, test_id)
) STRICT;

CREATE TABLE IF NOT EXISTS landing_receipts (
  landing_id TEXT PRIMARY KEY,
  target_branch TEXT NOT NULL,
  pre_land_sha TEXT NOT NULL,
  landed_sha TEXT NOT NULL,
  safety_ref TEXT NOT NULL,
  strategy TEXT NOT NULL,
  overlapping_files_json TEXT NOT NULL,
  landed_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS human_fix_tasks (
  task_id TEXT PRIMARY KEY,
  write_scope_json TEXT NOT NULL,
  downstream_json TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  human_paths_json TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  overridden_json TEXT NOT NULL,
  worker_pid INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS human_fix_contracts (
  contract_id TEXT NOT NULL,
  field TEXT NOT NULL,
  basis TEXT NOT NULL,
  task_id TEXT NOT NULL,
  PRIMARY KEY (contract_id, field)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS human_fix_workers (
  task_id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  paths_json TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ship_run_details (
  id TEXT PRIMARY KEY REFERENCES ship_runs(id) ON DELETE CASCADE,
  phase TEXT NOT NULL,
  repair_pushes_json TEXT NOT NULL CHECK (json_valid(repair_pushes_json)),
  total_repair_pushes INTEGER NOT NULL
) STRICT;
`;
var CODE_INDEX_MODULE_CARDS_DDL = `
CREATE TABLE IF NOT EXISTS module_cards (
  file_path TEXT NOT NULL,
  file_content_sha256 TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  card_json TEXT NOT NULL CHECK (json_valid(card_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (file_path, file_content_sha256, prompt_version)
) STRICT, WITHOUT ROWID;
`;
var SEEDED_EDGE_TYPES = ["expands", "contradicts", "informs", "waits_on"];
var STATE_V2_TABLES = [
  "canvas_layout",
  "investigations",
  "sweep_symbol_maps",
  "stop_events",
  "handoff_artifacts",
  "role_mailbox",
  "feature_coordination",
  "feature_read_sets",
  "feature_write_scopes",
  "feature_turns",
  "feature_worktree_slots",
  "merge_queue_items",
  "merge_queue_events",
  "merge_queue_worktrees",
  "ccr_requests",
  "ccr_audit_ledger",
  "ccr_wait_edges",
  "ccr_notices",
  "ccr_id_sequences",
  "undo_edges",
  "undo_inbox",
  "undo_workers",
  "undo_ownership",
  "user_messages",
  "message_clauses",
  "input_focus_snapshots",
  "hold_reason_details",
  "task_checkpoints",
  "feature_heads",
  "ambiguous_readings",
  "hold_reading_hits",
  "clarification_cards",
  "quarantined_candidates",
  "ambiguity_reminders",
  "quarantined_tests",
  "landing_receipts",
  "human_fix_tasks",
  "human_fix_contracts",
  "human_fix_workers",
  "ship_run_details",
  "human_steps",
  "human_step_counter",
  "vault_secret_metadata"
];
var HUMAN_STEPS_V2_SQL = `
CREATE TABLE IF NOT EXISTS human_steps (
  step_id TEXT PRIMARY KEY,
  step_type TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions_json TEXT NOT NULL,
  probe_spec_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'probing', 'verified', 'attested', 'failed')),
  last_probe_json TEXT,
  attested_at INTEGER,
  verified_at INTEGER,
  attestation_note TEXT,
  blocking_tasks_json TEXT NOT NULL,
  question_id TEXT,
  hard_local INTEGER NOT NULL CHECK (hard_local IN (0, 1)),
  resolution TEXT,
  graph_node_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS human_step_counter (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`;
var VAULT_SECRET_METADATA_SQL = `
CREATE TABLE IF NOT EXISTS vault_secret_metadata (
  secret_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  env_scope TEXT NOT NULL,
  name TEXT NOT NULL,
  last_four_masked TEXT NOT NULL,
  provider_hint TEXT,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  verified_status TEXT NOT NULL,
  credential_target TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  tagged_prod INTEGER NOT NULL CHECK (tagged_prod IN (0, 1)),
  test_override INTEGER NOT NULL CHECK (test_override IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS vault_secret_name_scope
  ON vault_secret_metadata(project_id, env_scope, name);
`;
function stateV2Sql() {
  return `${STATE_V2_SQL}
${INTEGRATOR_M3_SQL}
${STEERING_ROUTER_SQL}
${STEERING_HOLDS_SQL}
${HUMAN_STEPS_V2_SQL}
${VAULT_SECRET_METADATA_SQL}`;
}
function flag(value) {
  if (typeof value === "bigint")
    return Number(value);
  if (typeof value === "number")
    return value;
  if (typeof value === "string" && value.trim() !== "")
    return Number(value);
  return Number.NaN;
}
function assertTable(conn, name) {
  const row = conn.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (!row)
    throw new SchemaInvariantError(`migration did not create ${name}`);
}
var stateV2Migration = {
  kind: "additive",
  version: 2,
  name: STATE_V2_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(stateV2Sql());
  },
  check(conn) {
    for (const type of SEEDED_EDGE_TYPES) {
      const row = conn.prepare("SELECT invalidates FROM edge_types WHERE type = ?").get(type);
      const expected = type === "waits_on" ? 0 : 1;
      if (flag(row?.invalidates) !== expected) {
        throw new SchemaInvariantError(`edge type ${type} was not seeded`);
      }
    }
    for (const table of STATE_V2_TABLES)
      assertTable(conn, table);
    const undone = conn.prepare("SELECT terminal FROM feature_states WHERE state = 'UNDONE'").get();
    if (flag(undone?.terminal) !== 1)
      throw new SchemaInvariantError("feature state UNDONE was not seeded");
  }
};
var codeIndexV2Migration = {
  kind: "additive",
  version: 2,
  name: CODE_INDEX_V2_MIGRATION_NAME,
  targetDb: "code-index",
  apply(conn) {
    conn.exec(SCHEMA_MIGRATIONS_DDL);
    conn.exec(CODE_INDEX_MODULE_CARDS_DDL);
  },
  check(conn) {
    assertTable(conn, "schema_migrations");
    assertTable(conn, "module_cards");
  }
};
var GLOBAL_FOOTPRINTS_V2_MIGRATION_NAME = "global-v2-footprint-calibration";
var FOOTPRINT_V2_COLUMNS = [
  "p90_mb",
  "peak_ram_mb",
  "peak_cpu_time_ms",
  "disk_write_bytes",
  "wall_clock_ms",
  "high_watermark_mb",
  "predicted_mb",
  "peak_ram_samples_json"
];
var GLOBAL_FOOTPRINTS_V2_SQL = `
ALTER TABLE footprints ADD COLUMN p90_mb INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN peak_ram_mb INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN peak_cpu_time_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN disk_write_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN wall_clock_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN high_watermark_mb REAL NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN predicted_mb INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footprints ADD COLUMN peak_ram_samples_json TEXT NOT NULL DEFAULT '[]';
`;
var PROVIDER_GLOBAL_V2_SQL = `
CREATE TABLE IF NOT EXISTS policy_history (
  policy_version INTEGER PRIMARY KEY,
  published_at TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  diff_summary TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS connection_profiles (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  profile_json TEXT NOT NULL CHECK (json_valid(profile_json)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS model_weights (
  connection_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (connection_id, model_id)
) STRICT;

CREATE TABLE IF NOT EXISTS adapter_conformance (
  adapter_id TEXT NOT NULL,
  cli_version TEXT NOT NULL,
  os_sandbox_tier TEXT NOT NULL,
  mode TEXT NOT NULL,
  suite_version TEXT NOT NULL,
  trust TEXT NOT NULL,
  payload TEXT NOT NULL,
  signature TEXT NOT NULL,
  report_json TEXT NOT NULL CHECK (json_valid(report_json)),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (adapter_id, cli_version, os_sandbox_tier, mode, suite_version)
) STRICT;
`;
var GITHUB_RATE_STATE_SQL = `
CREATE TABLE IF NOT EXISTS github_rate_state (
  account_key TEXT PRIMARY KEY,
  last_mutation_at INTEGER NOT NULL,
  minute_window_start INTEGER NOT NULL,
  hour_window_start INTEGER NOT NULL,
  mutations_this_minute INTEGER NOT NULL,
  mutations_this_hour INTEGER NOT NULL,
  paused_until INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`;
var globalFootprintsV2Migration = {
  kind: "additive",
  version: 2,
  name: GLOBAL_FOOTPRINTS_V2_MIGRATION_NAME,
  targetDb: "global",
  apply(conn) {
    conn.exec(GLOBAL_FOOTPRINTS_V2_SQL);
    conn.exec(VAULT_SECRET_METADATA_SQL);
    conn.exec(PROVIDER_GLOBAL_V2_SQL);
    conn.exec(GITHUB_RATE_STATE_SQL);
  },
  check(conn) {
    const rows = conn.prepare("PRAGMA table_info(footprints)").all();
    const names = new Set(rows.map((row) => String(row.name)));
    for (const column of FOOTPRINT_V2_COLUMNS) {
      if (!names.has(column))
        throw new SchemaInvariantError(`footprints.${column} was not added`);
    }
    assertTable(conn, "vault_secret_metadata");
    assertTable(conn, "policy_history");
    assertTable(conn, "connection_profiles");
    assertTable(conn, "model_weights");
    assertTable(conn, "adapter_conformance");
    assertTable(conn, "github_rate_state");
  }
};

// ../../packages/db/dist/migrations/v3.js
var STATE_V3_MIGRATION_NAME = "state-v3-model-sessions";
var STATE_V3_SQL = `
CREATE TABLE IF NOT EXISTS model_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  key TEXT NOT NULL,
  parent_id TEXT,
  parent_seq INTEGER,
  revision TEXT NOT NULL,
  role_hash TEXT NOT NULL,
  snapshot_sha256 TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS model_sessions_lookup
  ON model_sessions(project_id, stage, key, revision, role_hash, status);

CREATE TABLE IF NOT EXISTS model_session_turns (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  prompt_version TEXT,
  input_tokens INTEGER,
  cache_hit_tokens INTEGER,
  cache_miss_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);
`;
var STATE_V3_TABLES = ["model_sessions", "model_session_turns"];
function assertTable2(conn, name) {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (row === void 0)
    throw new SchemaInvariantError(`table ${name} was not created`);
}
var stateV3Migration = {
  kind: "additive",
  version: 3,
  name: STATE_V3_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V3_SQL);
  },
  check(conn) {
    for (const table of STATE_V3_TABLES)
      assertTable2(conn, table);
  }
};

// ../../packages/db/dist/migrations/durable-turns.js
var STATE_DURABLE_TURNS_MIGRATION_NAME = "state-durable-turns-and-claims";
var GLOBAL_EF_LINKS_MIGRATION_NAME = "global-ef-links";
var CHAT_TURNS_BASE_SQL = `
CREATE TABLE IF NOT EXISTS chat_turns (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  work_item  TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  target     TEXT,
  text       TEXT NOT NULL,
  card_json  TEXT,
  meta_json  TEXT,
  created_at INTEGER NOT NULL
) STRICT;
`;
var CHAT_TURN_COLUMNS = [
  {
    name: "status",
    ddl: "ALTER TABLE chat_turns ADD COLUMN status TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('streaming', 'complete', 'interrupted'))"
  },
  { name: "op_id", ddl: "ALTER TABLE chat_turns ADD COLUMN op_id TEXT" },
  { name: "parent_turn", ddl: "ALTER TABLE chat_turns ADD COLUMN parent_turn TEXT" },
  { name: "updated_at", ddl: "ALTER TABLE chat_turns ADD COLUMN updated_at INTEGER" }
];
var STATE_V4_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS chat_turns_op_role
  ON chat_turns(op_id, role) WHERE op_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS chat_turns_status
  ON chat_turns(status) WHERE status <> 'complete';

CREATE TABLE IF NOT EXISTS run_claims (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('discovery_turn', 'steering_turn', 'pipeline_stage', 'build_run')),
  op_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  released_at INTEGER,
  outcome TEXT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS run_claims_open_op
  ON run_claims(kind, op_id) WHERE released_at IS NULL AND op_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS run_claims_open
  ON run_claims(project_id, released_at) WHERE released_at IS NULL;

-- Which EF project an outbox event belongs to. Kept beside the outbox rather than inside the event payload, so
-- existing payload shapes do not change and replay can still tag every event with its project.
CREATE TABLE IF NOT EXISTS outbox_project (
  seq INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL
) STRICT;
`;
function columnNames(conn, table) {
  return new Set(conn.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name)));
}
function assertTable3(conn, name) {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (row === void 0)
    throw new SchemaInvariantError(`table ${name} was not created`);
}
var stateDurableTurnsMigration = {
  kind: "additive",
  version: 4,
  name: STATE_DURABLE_TURNS_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(CHAT_TURNS_BASE_SQL);
    const present = columnNames(conn, "chat_turns");
    for (const column of CHAT_TURN_COLUMNS) {
      if (!present.has(column.name))
        conn.exec(column.ddl);
    }
    conn.exec(STATE_V4_SQL);
  },
  check(conn) {
    assertTable3(conn, "chat_turns");
    assertTable3(conn, "run_claims");
    assertTable3(conn, "outbox_project");
    const present = columnNames(conn, "chat_turns");
    for (const column of CHAT_TURN_COLUMNS) {
      if (!present.has(column.name))
        throw new SchemaInvariantError(`chat_turns.${column.name} was not added`);
    }
  }
};
var GLOBAL_V3_SQL = `
CREATE TABLE IF NOT EXISTS ef_links (
  opencode_project_id TEXT NOT NULL,
  opencode_session_id TEXT NOT NULL,
  ef_project_id TEXT NOT NULL,
  work_item_id TEXT,
  created_at INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('primary', 'thread', 'gateway')),
  PRIMARY KEY (opencode_session_id, role)
) STRICT, WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ef_links_by_project ON ef_links(ef_project_id);
`;
var globalEfLinksMigration = {
  kind: "additive",
  version: 3,
  name: GLOBAL_EF_LINKS_MIGRATION_NAME,
  targetDb: "global",
  apply(conn) {
    conn.exec(GLOBAL_V3_SQL);
  },
  check(conn) {
    assertTable3(conn, "ef_links");
  }
};

// ../../packages/db/dist/migrations/v4.js
var STATE_V4_MIGRATION_NAME = "state-v4-component-node-kind";
var STATE_V4_SQL2 = `INSERT OR IGNORE INTO node_kinds(kind, is_requirement) VALUES ('component', 0);`;
var stateV4Migration = {
  kind: "data",
  version: 5,
  name: STATE_V4_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V4_SQL2);
  },
  check(conn) {
    const row = conn.prepare("SELECT kind FROM node_kinds WHERE kind = 'component'").get();
    if (row === void 0)
      throw new SchemaInvariantError("node kind component was not created");
  }
};

// ../../packages/db/dist/migrations/v5.js
var STATE_V5_MIGRATION_NAME = "state-v5-baseline-debt";
var STATE_V5_SQL = `
CREATE TABLE IF NOT EXISTS baseline_debt (
  fingerprint TEXT PRIMARY KEY,
  baseline_commit TEXT NOT NULL,
  path TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','fixed','waived','superseded'))
) STRICT;

CREATE INDEX IF NOT EXISTS baseline_debt_by_path ON baseline_debt(path, status);
`;
var stateV5Migration = {
  kind: "additive",
  version: 6,
  name: STATE_V5_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V5_SQL);
  },
  check(conn) {
    const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'baseline_debt'").get();
    if (row === void 0)
      throw new SchemaInvariantError("table baseline_debt was not created");
  }
};

// ../../packages/db/dist/migrations/v6.js
var STATE_V6_MIGRATION_NAME = "state-v6-combination-subsystem";
var GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME = "global-v4-combination-handoffs";
var STATE_V6_SQL = `
CREATE TABLE IF NOT EXISTS combination_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  trigger_mode TEXT NOT NULL CHECK (trigger_mode IN (
    'post_wave_auto', 'pre_release_gate', 'brownfield_rescue', 'manual_trigger', 'resumed_handoff'
  )),
  sizing_tier TEXT NOT NULL CHECK (sizing_tier IN ('S', 'M', 'L')),
  status TEXT NOT NULL CHECK (status IN (
    'INVENTORY_SCANNING', 'AST_AND_RADAR_SCANNING', 'CHUNK_AUDITING',
    'CHECKPOINT_PAUSED', 'BLOCKED_AUTHORITY_CONFLICT', 'PLANNING_DAG',
    'VALIDATION_FAILED', 'WAVE_EXECUTING', 'HANDOFF_EXPORTED',
    'WAVE_GATE_VERIFYING', 'WAVE_BLOCKED_ESCALATED', 'PHASE9_LIVE_CERTIFYING',
    'READY_TO_LAND', 'LANDED', 'ABORTED'
  )),
  main_branch TEXT NOT NULL DEFAULT 'main',
  main_sha TEXT NOT NULL,
  integration_branch TEXT NOT NULL DEFAULT 'harness/integration',
  integration_head_sha TEXT NOT NULL,
  integration_worktree_path TEXT NOT NULL,
  handoff_branch TEXT,
  handoff_head_sha TEXT,
  remote_repo_url TEXT,
  lease_owner TEXT,
  lease_acquired_at INTEGER,
  total_units INTEGER NOT NULL DEFAULT 0,
  total_chunks INTEGER NOT NULL DEFAULT 0,
  total_findings INTEGER NOT NULL DEFAULT 0,
  total_tasks INTEGER NOT NULL DEFAULT 0,
  completed_tasks INTEGER NOT NULL DEFAULT 0,
  validator_passed INTEGER NOT NULL DEFAULT 0 CHECK (validator_passed IN (0, 1)),
  os_platform_started TEXT NOT NULL CHECK (os_platform_started IN ('win32', 'linux', 'darwin')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_combination_runs_project_status
  ON combination_runs(project_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS combination_inventory_units (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_num TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  short_sha TEXT NOT NULL,
  commit_subject TEXT NOT NULL,
  worktree_path TEXT,
  classification TEXT NOT NULL CHECK (classification IN (
    'already_merged', 'active_unmerged', 'dirty_delta_present', 'superseded_empty', 'baseline_only'
  )),
  exclusion_reason TEXT,
  changed_files_json TEXT NOT NULL,
  owned_roots_json TEXT NOT NULL,
  handoff_sha256 TEXT,
  assigned_chunk_id TEXT,
  assigned_task_id TEXT,
  UNIQUE(run_id, branch_name)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_dirty_patches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL REFERENCES combination_inventory_units(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL,
  dirty_files_json TEXT NOT NULL,
  patch_rel_path TEXT NOT NULL,
  patch_sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  capture_method TEXT NOT NULL CHECK (capture_method IN ('git_diff_head_binary', 'untracked_synthetic_bundle')),
  apply_status TEXT NOT NULL DEFAULT 'pending' CHECK (apply_status IN (
    'pending', 'bound_to_task', 'applied', 'superseded_by_merge', 'conflict_halted'
  )),
  applied_in_task_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS audit_chunks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  pass_number INTEGER NOT NULL,
  chunk_number INTEGER NOT NULL,
  domain_label TEXT NOT NULL,
  unit_ids_json TEXT NOT NULL,
  files_inspected_json TEXT NOT NULL,
  radar_hits_json TEXT NOT NULL,
  report_markdown_sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'failed')),
  tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS audit_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  finding_code TEXT NOT NULL,
  chunk_id TEXT REFERENCES audit_chunks(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'UNVERIFIED', 'BLOCKED', 'DUPLICATE', 'REJECTED', 'RESOLVED')),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
  category TEXT NOT NULL CHECK (category IN (
    'LOCAL_DEFECT', 'INTEGRATION_SEAM', 'CONTRACT_MISMATCH', 'MISSING_WIRING',
    'SHARED_FILE_CONFLICT', 'SCHEMA_MISMATCH', 'ARCHITECTURE_VIOLATION',
    'SECURITY', 'BUILD', 'TEST_GAP'
  )),
  radar_class INTEGER CHECK (radar_class BETWEEN 1 AND 12),
  affected_units_json TEXT NOT NULL,
  files_and_symbols_json TEXT NOT NULL,
  actual_implementation TEXT NOT NULL,
  required_architecture TEXT NOT NULL,
  authority_rank_resolved INTEGER CHECK (authority_rank_resolved BETWEEN 1 AND 8),
  evidence TEXT NOT NULL,
  why_defect TEXT NOT NULL,
  required_correction TEXT NOT NULL,
  dependencies_json TEXT NOT NULL,
  verification_rule TEXT NOT NULL,
  integration_priority INTEGER NOT NULL,
  resolved_commit_sha TEXT,
  resolved_at INTEGER,
  UNIQUE(run_id, finding_code)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_audit_findings_run_status
  ON audit_findings(run_id, status, severity);

CREATE TABLE IF NOT EXISTS combination_waves (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  wave_index INTEGER NOT NULL,
  wave_label TEXT NOT NULL,
  milestone_code TEXT,
  dependency_rationale TEXT NOT NULL,
  proof_gate_spec TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'executing', 'gate_verifying', 'passed', 'failed'
  )),
  certified_commit_sha TEXT,
  certified_at INTEGER,
  UNIQUE(run_id, wave_index)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_code TEXT NOT NULL,
  sequence_order INTEGER NOT NULL,
  wave_id TEXT NOT NULL REFERENCES combination_waves(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  risk_route TEXT NOT NULL CHECK (risk_route IN ('pro', 'std')),
  risk_score INTEGER NOT NULL,
  is_milestone_gate INTEGER NOT NULL DEFAULT 0 CHECK (is_milestone_gate IN (0, 1)),
  spec_json TEXT NOT NULL,
  rendered_non_blank_lines INTEGER NOT NULL,
  spec_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'scouting', 'executing', 'done', 'halted_stop', 'blocked_escalated', 'skipped'
  )),
  attempts_count INTEGER NOT NULL DEFAULT 0,
  commit_sha TEXT,
  wip_snapshot_branch TEXT,
  proof_summary TEXT,
  scout_dossier_json TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE(run_id, task_code),
  UNIQUE(run_id, sequence_order)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_task_findings (
  task_id TEXT NOT NULL REFERENCES combination_tasks(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL REFERENCES audit_findings(id) ON DELETE CASCADE,
  resolution_kind TEXT NOT NULL CHECK (resolution_kind IN ('seam', 'local_defect')),
  PRIMARY KEY (task_id, finding_id)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_execution_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES combination_tasks(id) ON DELETE SET NULL,
  wave_id TEXT REFERENCES combination_waves(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN (
    'integrator_worker', 'prep_scout', 'gate_auditor', 'coordinator', 'human_override'
  )),
  model_id TEXT NOT NULL,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN (
    'task_complete', 'patch_applied', 'authority_override', 'wave_gate', 'reconcile_duplicate',
    'halt_stop', 'cloud_handoff', 'phase9_launch'
  )),
  base_head_sha TEXT NOT NULL,
  new_head_sha TEXT,
  branches_merged_json TEXT NOT NULL,
  patches_applied_json TEXT NOT NULL,
  findings_fixed_json TEXT NOT NULL,
  files_changed_json TEXT NOT NULL,
  commands_run_json TEXT NOT NULL,
  narrative_markdown TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS wave_gate_receipts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  wave_id TEXT NOT NULL REFERENCES combination_waves(id) ON DELETE CASCADE,
  execution_os TEXT NOT NULL CHECK (execution_os IN ('win32', 'linux', 'darwin')),
  verified_commit_sha TEXT NOT NULL,
  build_passed INTEGER NOT NULL CHECK (build_passed IN (0, 1)),
  typecheck_passed INTEGER NOT NULL CHECK (typecheck_passed IN (0, 1)),
  lint_passed INTEGER NOT NULL CHECK (lint_passed IN (0, 1)),
  lint_heap_mb INTEGER,
  schema_test_passed INTEGER NOT NULL CHECK (schema_test_passed IN (0, 1)),
  diagrams_check_passed INTEGER NOT NULL CHECK (diagrams_check_passed IN (0, 1)),
  product_executed INTEGER NOT NULL DEFAULT 0 CHECK (product_executed IN (0, 1)),
  suites_summary_json TEXT NOT NULL,
  deferred_os_assertions_json TEXT NOT NULL,
  working_tree_clean INTEGER NOT NULL CHECK (working_tree_clean IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE VIEW IF NOT EXISTS combination_run_summary AS
SELECT
  r.id AS run_id,
  r.status,
  r.sizing_tier,
  r.integration_head_sha,
  (SELECT COUNT(*) FROM combination_inventory_units u WHERE u.run_id = r.id) AS unit_count,
  (SELECT COUNT(*) FROM combination_dirty_patches p WHERE p.run_id = r.id AND p.apply_status <> 'applied') AS pending_patches,
  (SELECT COUNT(*) FROM audit_findings f WHERE f.run_id = r.id AND f.status IN ('CONFIRMED','UNVERIFIED','BLOCKED')) AS open_findings,
  (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id AND t.status = 'done') AS tasks_done,
  (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id) AS tasks_total,
  (SELECT COUNT(*) FROM wave_gate_receipts g WHERE g.run_id = r.id AND json_array_length(g.deferred_os_assertions_json) > 0) AS gates_with_deferred_os_checks
FROM combination_runs r;
`;
var GLOBAL_V4_SQL = `
CREATE TABLE IF NOT EXISTS combination_handoffs (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  remote_repo_url TEXT,
  handoff_branch TEXT NOT NULL,
  handoff_head_sha TEXT NOT NULL,
  last_integration_sha TEXT NOT NULL,
  next_task_code TEXT,
  deferred_os_checks_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_combination_handoffs_project
  ON combination_handoffs(project_id, updated_at DESC);
`;
var STATE_V6_TABLES = [
  "combination_runs",
  "combination_inventory_units",
  "combination_dirty_patches",
  "audit_chunks",
  "audit_findings",
  "combination_waves",
  "combination_tasks",
  "combination_task_findings",
  "combination_execution_log",
  "wave_gate_receipts"
];
function assertObject(conn, type, name) {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get(type, name);
  if (row === void 0) {
    throw new SchemaInvariantError(`${type} ${name} was not created`);
  }
}
var stateV6Migration = {
  kind: "additive",
  version: 7,
  name: STATE_V6_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V6_SQL);
  },
  check(conn) {
    for (const table of STATE_V6_TABLES) {
      assertObject(conn, "table", table);
    }
    assertObject(conn, "view", "combination_run_summary");
  }
};
var globalCombinationHandoffsMigration = {
  kind: "additive",
  version: 4,
  name: GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME,
  targetDb: "global",
  apply(conn) {
    conn.exec(GLOBAL_V4_SQL);
  },
  check(conn) {
    assertObject(conn, "table", "combination_handoffs");
  }
};

// ../../packages/db/dist/migrations/swarm-events.js
var STATE_V8_SWARM_EVENTS_MIGRATION_NAME = "state-v8-swarm-events";
var STATE_V8_SQL = `
CREATE TABLE IF NOT EXISTS swarm_events (
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  t TEXT NOT NULL,
  at INTEGER NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  appended_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, seq)
) STRICT;

CREATE TRIGGER IF NOT EXISTS swarm_events_no_update
BEFORE UPDATE ON swarm_events
BEGIN
  SELECT RAISE(ABORT, 'swarm_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS swarm_events_no_delete
BEFORE DELETE ON swarm_events
BEGIN
  SELECT RAISE(ABORT, 'swarm_events is append-only');
END;
`;
function assertObject2(conn, type, name) {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get(type, name);
  if (row === void 0)
    throw new SchemaInvariantError(`${type} ${name} was not created`);
}
var stateV8SwarmEventsMigration = {
  kind: "additive",
  version: 8,
  name: STATE_V8_SWARM_EVENTS_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V8_SQL);
  },
  check(conn) {
    assertObject2(conn, "table", "swarm_events");
    assertObject2(conn, "trigger", "swarm_events_no_update");
    assertObject2(conn, "trigger", "swarm_events_no_delete");
  }
};

// ../../packages/db/dist/migrations/discovery-turn-thread.js
var STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME = "state-v9-discovery-turn-thread";
var STATE_V9_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS turns_by_thread ON turns(thread_id, created_at);
`;
function columnNames2(conn, table) {
  return new Set(conn.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name)));
}
var stateV9DiscoveryTurnThreadMigration = {
  kind: "additive",
  version: 9,
  name: STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    if (!columnNames2(conn, "turns").has("thread_id")) {
      conn.exec("ALTER TABLE turns ADD COLUMN thread_id TEXT");
    }
    conn.exec(STATE_V9_INDEX_SQL);
  },
  check(conn) {
    if (!columnNames2(conn, "turns").has("thread_id")) {
      throw new SchemaInvariantError("turns.thread_id was not added");
    }
  }
};

// ../../packages/db/dist/migrations/production.js
var PRODUCTION_SCHEMA_VERSION = 1;
var productionMigrations = Object.freeze([
  stateV2Migration,
  codeIndexV2Migration,
  globalFootprintsV2Migration,
  stateV3Migration,
  stateDurableTurnsMigration,
  globalEfLinksMigration,
  stateV4Migration,
  stateV5Migration,
  stateV6Migration,
  stateV8SwarmEventsMigration,
  globalCombinationHandoffsMigration,
  stateV9DiscoveryTurnThreadMigration
]);

// ../../packages/db/dist/migrations/registry.js
var KINDS = ["additive", "rebuild", "data"];
var TARGETS = ["global", "state", "code-index"];
function maxKnownSchemaVersion(migrations, targetDb, baselineSchemaVersion) {
  let max = baselineSchemaVersion;
  for (const migration of migrations) {
    if (migration.targetDb === targetDb && migration.version > max)
      max = migration.version;
  }
  return max;
}
function pendingMigrations(migrations, targetDb, userVersion) {
  return migrations.filter((migration) => migration.targetDb === targetDb && migration.version > userVersion);
}
function validateMigrationRegistry(migrations, baselineSchemaVersion = 1) {
  const problems = [];
  if (!Number.isSafeInteger(baselineSchemaVersion) || baselineSchemaVersion < 0) {
    problems.push("baseline schema version must be a non-negative integer");
  }
  const names = /* @__PURE__ */ new Set();
  const seenVersion = {
    global: /* @__PURE__ */ new Set(),
    state: /* @__PURE__ */ new Set(),
    "code-index": /* @__PURE__ */ new Set()
  };
  const lastVersion = {
    global: baselineSchemaVersion,
    state: baselineSchemaVersion,
    "code-index": baselineSchemaVersion
  };
  for (const migration of migrations) {
    if (!migration || typeof migration !== "object") {
      problems.push("migration entry is not an object");
      continue;
    }
    if (!TARGETS.includes(migration.targetDb)) {
      problems.push(`migration "${migration.name}" has targetDb "${String(migration.targetDb)}"`);
      continue;
    }
    if (!KINDS.includes(migration.kind)) {
      problems.push(`migration "${migration.name}" has kind "${String(migration.kind)}"`);
    }
    if (typeof migration.name !== "string" || migration.name.trim() === "" || /\s/.test(migration.name)) {
      problems.push("migration name must be a non-empty string without whitespace");
    } else if (names.has(migration.name)) {
      problems.push(`duplicate migration name "${migration.name}"`);
    } else {
      names.add(migration.name);
    }
    if (!Number.isSafeInteger(migration.version) || migration.version < 1) {
      problems.push(`migration "${migration.name}" version must be a positive integer`);
      continue;
    }
    if (migration.version <= baselineSchemaVersion) {
      problems.push(`migration "${migration.name}" version ${migration.version} collides with pinned baseline schema version ${baselineSchemaVersion}`);
    }
    if (seenVersion[migration.targetDb].has(migration.version)) {
      problems.push(`duplicate ${migration.targetDb} migration version ${migration.version}`);
    }
    seenVersion[migration.targetDb].add(migration.version);
    const expected = lastVersion[migration.targetDb] + 1;
    if (migration.version !== expected) {
      problems.push(`${migration.targetDb} migration versions must be contiguous (${expected} expected, found ${migration.version} for "${migration.name}")`);
    }
    lastVersion[migration.targetDb] = migration.version;
    if (typeof migration.apply !== "function") {
      problems.push(`migration "${migration.name}" is missing apply()`);
    }
    if (migration.check !== void 0 && typeof migration.check !== "function") {
      problems.push(`migration "${migration.name}" check must be a function`);
    }
  }
  if (problems.length > 0)
    throw new MigrationRegistryError(problems);
}

// ../../packages/db/dist/state-db/constants.js
var APP_SUPPORTED_SCHEMA_VERSION = maxKnownSchemaVersion(productionMigrations, "state", PRODUCTION_SCHEMA_VERSION);
var BOOTSTRAP_MIGRATION_NAME = "state-schema-v1";
var BOOTSTRAP_MIGRATION_KIND = "additive";
var DEFAULT_APP_VERSION = "0.0.0";
var WEEK_MS = 7 * 24 * 60 * 60 * 1e3;
var WRITER_BUSY_TIMEOUT_MS = 5e3;
var META_KEYS = {
  projectId: "project_id",
  streamEpoch: "stream_epoch",
  lastRev: "last_rev",
  writerEpoch: "writer_epoch",
  createdAt: "created_at",
  owner: "owner",
  lastIntegrityCheckAt: "last_integrity_check_at",
  safeMode: "safe_mode",
  safeModeReason: "safe_mode_reason",
  safeModeDiagnostics: "safe_mode_diagnostics"
};
var INITIAL_STREAM_EPOCH = 1;
var INITIAL_WRITER_EPOCH = 1;
var INITIAL_LAST_REV = 0;
var RENAME_DELAYS_MS = [50, 100, 200, 400, 800, 1e3, 1e3, 1e3, 1e3, 1e3];
var SCHEMA_VIEWS = [
  "requirements",
  "task_requirements",
  "check_requirements",
  "waivers"
];

// ../../packages/db/dist/state-db/errors.js
var ProjectSafeModeError = class extends Error {
  reason;
  diagnostics;
  constructor(reason, diagnostics) {
    super(`Project is in safe mode (${reason}). New task dispatches and mutating writes are refused. ${diagnostics.message}`);
    this.name = "ProjectSafeModeError";
    this.reason = reason;
    this.diagnostics = diagnostics;
  }
};
var ReadOnlyDatabaseError = class extends Error {
  constructor(message = 'This project is open read-only because another EF window has it, so nothing was saved. Close that window, then choose "Use it here".') {
    super(message);
    this.name = "ReadOnlyDatabaseError";
  }
};
var DatabaseVersionTooNewError = class extends Error {
  dbVersion;
  supportedVersion;
  backupDirectory;
  constructor(dbVersion, supportedVersion, backupDirectory) {
    super(`This project's data was made by a newer EF. Nothing was changed. Update this copy of EF, then open the project again, or use "Restore an older copy" on the EF screen. (data version ${dbVersion}, this copy reads up to ${supportedVersion}; backups are in ${backupDirectory})`);
    this.name = "DatabaseVersionTooNewError";
    this.dbVersion = dbVersion;
    this.supportedVersion = supportedVersion;
    this.backupDirectory = backupDirectory;
  }
};
var DatabaseSchemaVersionError = class extends Error {
  dbVersion;
  supportedVersion;
  constructor(dbVersion, supportedVersion) {
    super(`Database schema version ${dbVersion} does not match the supported version ${supportedVersion}.`);
    this.name = "DatabaseSchemaVersionError";
    this.dbVersion = dbVersion;
    this.supportedVersion = supportedVersion;
  }
};
var ClosedDatabaseError = class extends Error {
  constructor() {
    super("This project database handle is closed.");
    this.name = "ClosedDatabaseError";
  }
};
var WorldReadableProjectPathError = class extends Error {
  projectDir;
  constructor(projectDir) {
    super(`Refusing to place state.db at ${projectDir}. Project files must stay inside the current user profile and must not use a world-readable path.`);
    this.name = "WorldReadableProjectPathError";
    this.projectDir = projectDir;
  }
};

// ../../packages/db/dist/state-db/logger.js
function createDefaultLogger() {
  return {
    info(message, fields) {
      writeLog("info", message, fields);
    },
    warn(message, fields) {
      writeLog("warn", message, fields);
    },
    error(message, fields) {
      writeLog("error", message, fields);
    }
  };
}
function writeLog(level, message, fields) {
  let line;
  try {
    line = `${JSON.stringify({
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      level,
      component: "state-db",
      msg: message,
      fields: fields === void 0 ? {} : fields
    })}
`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    line = `${JSON.stringify({
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      level: "error",
      component: "state-db",
      msg: "state-db log record could not be encoded",
      fields: { reason }
    })}
`;
  }
  process.stderr.write(line);
}

// ../../packages/db/dist/state-db/paths.js
import fs2 from "node:fs";
import os from "node:os";
import path4 from "node:path";
var PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function defaultHarnessRoot() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) {
      throw new Error("LOCALAPPDATA is not set; cannot locate the EFHarness data directory.");
    }
    return path4.join(localAppData, "EFHarness");
  }
  const base = process.env.XDG_DATA_HOME ?? path4.join(os.homedir(), ".local", "share");
  return path4.join(base, "EFHarness");
}
function assertProjectId(projectId) {
  if (!PROJECT_ID_PATTERN.test(projectId) || WINDOWS_RESERVED.test(projectId)) {
    throw new Error(`Project id ${JSON.stringify(projectId)} is not a single path segment. Use letters, digits, '.', '_' or '-'.`);
  }
}
function resolveProjectPaths(projectId, rootDir) {
  assertProjectId(projectId);
  const root = path4.resolve(rootDir ?? defaultHarnessRoot());
  const projectDir = path4.join(root, "projects", projectId);
  assertPrivateProjectPath(projectDir);
  return {
    rootDir: root,
    projectDir,
    databasePath: path4.join(projectDir, "state.db"),
    lockPath: path4.join(projectDir, "state.db.lock"),
    backupDirectory: path4.join(projectDir, "backups"),
    initTempPath: path4.join(projectDir, "state.db.init.tmp")
  };
}
function assertPrivateProjectPath(projectDir) {
  const resolved = path4.resolve(projectDir);
  if (process.platform !== "win32")
    return;
  const lowered = resolved.toLowerCase();
  for (const root of sharedWindowsRoots()) {
    if (lowered === root || lowered.startsWith(`${root}\\`)) {
      throw new WorldReadableProjectPathError(resolved);
    }
  }
}
function ensureProjectDirectories(paths) {
  fs2.mkdirSync(paths.projectDir, { recursive: true });
  fs2.mkdirSync(paths.backupDirectory, { recursive: true });
  tightenDirectoryPermissions(paths.projectDir);
  tightenDirectoryPermissions(paths.backupDirectory);
}
function tightenDirectoryPermissions(directory) {
  if (process.platform === "win32")
    return;
  fs2.chmodSync(directory, 448);
}
function tightenDatabasePermissions(filePath) {
  if (process.platform === "win32")
    return;
  fs2.chmodSync(filePath, 384);
}
function sharedWindowsRoots() {
  const candidates = [
    process.env.PUBLIC,
    process.env.ProgramData,
    "C:\\Users\\Public",
    "C:\\ProgramData"
  ];
  const roots = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    if (!candidate)
      continue;
    roots.add(path4.resolve(candidate).toLowerCase());
  }
  return [...roots];
}

// ../../packages/db/dist/state-db/project-state-db.js
import fs12 from "node:fs";
import path8 from "node:path";

// ../../packages/db/dist/migrations/open-upgrade.js
import fs5 from "node:fs";

// ../../packages/db/dist/migrations/connection.js
import { createRequire } from "node:module";

// ../../packages/db/dist/migrations/search-text.js
function efSearchText(value) {
  return splitSearchText(value);
}

// ../../packages/db/dist/migrations/connection.js
var require2 = createRequire(__efAt("../../../packages/db/dist/migrations/connection.js"));
function loadDatabaseSync() {
  const loaded = require2("node:sqlite");
  return loaded.DatabaseSync;
}
function normalizeSqlValue(value) {
  if (value === void 0)
    return void 0;
  if (value === null)
    return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint")
    return value;
  if (value instanceof Uint8Array)
    return value;
  if (typeof value === "boolean")
    return value ? 1 : 0;
  return String(value);
}
function materialize(row) {
  if (row === void 0 || row === null || typeof row !== "object")
    return void 0;
  const copy = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    copy[key] = normalizeSqlValue(value);
  }
  return copy;
}
var NodeSqliteStatement2 = class {
  statement;
  constructor(statement) {
    this.statement = statement;
  }
  run(...params) {
    const result = this.statement.run(...params);
    const changes = typeof result.changes === "bigint" ? Number(result.changes) : result.changes;
    return { changes, lastInsertRowid: result.lastInsertRowid };
  }
  get(...params) {
    return materialize(this.statement.get(...params));
  }
  all(...params) {
    const rows = this.statement.all(...params);
    const materialized = [];
    for (const row of rows) {
      const copy = materialize(row);
      if (copy)
        materialized.push(copy);
    }
    return materialized;
  }
};
var NodeSqliteConnection = class {
  db;
  closed = false;
  constructor(db) {
    this.db = db;
  }
  exec(sql) {
    this.db.exec(sql);
  }
  prepare(sql) {
    return new NodeSqliteStatement2(this.db.prepare(sql));
  }
  registerFunction(name, fn) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Unsafe SQL function name: ${name}`);
    }
    this.db.function(name, { deterministic: true }, (value) => {
      const normalized = normalizeSqlValue(value);
      return fn(normalized === void 0 ? null : normalized);
    });
  }
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.db.close();
  }
};
function openNodeSqliteConnection(dbPath, options) {
  const DatabaseSync18 = loadDatabaseSync();
  const db = new DatabaseSync18(dbPath, { readOnly: options.readOnly, timeout: 5e3 });
  const connection = new NodeSqliteConnection(db);
  connection.exec("PRAGMA foreign_keys = ON");
  connection.exec("PRAGMA busy_timeout = 5000");
  if (!options.readOnly && options.registerSearch !== false && options.targetDb === "state") {
    const search = options.searchText ?? efSearchText;
    connection.registerFunction("ef_search_text", search);
  }
  return connection;
}
function createNodeSqliteConnectionFactory(overrides) {
  return {
    open(dbPath, options) {
      const openOptions = {
        readOnly: options.readOnly,
        targetDb: options.targetDb,
        ...overrides?.registerSearch !== void 0 ? { registerSearch: overrides.registerSearch } : {},
        ...overrides?.searchText !== void 0 ? { searchText: overrides.searchText } : {}
      };
      return openNodeSqliteConnection(dbPath, openOptions);
    }
  };
}

// ../../packages/db/dist/migrations/sql.js
var IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
function sqlStringLiteral(value) {
  if (value.includes("\0")) {
    throw new Error("SQL string literal cannot contain NUL");
  }
  return `'${value.replaceAll("'", "''")}'`;
}
function sqlitePath(filePath) {
  return sqlStringLiteral(filePath.replaceAll("\\", "/"));
}
function tableExists(conn, name) {
  const row = conn.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?").get(name);
  return row !== void 0;
}
function readUserVersion(conn) {
  return readPragmaNumber(conn, "user_version");
}
function setUserVersion(conn, version) {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new Error(`Refusing to set PRAGMA user_version to ${version}`);
  }
  conn.exec(`PRAGMA user_version = ${version}`);
}
function readPragmaNumber(conn, pragma) {
  if (!IDENTIFIER.test(pragma)) {
    throw new Error(`Unsafe PRAGMA name: ${pragma}`);
  }
  const row = conn.prepare(`PRAGMA ${pragma}`).get();
  const value = row?.[pragma];
  if (typeof value === "bigint")
    return Number(value);
  if (typeof value === "number")
    return value;
  if (typeof value === "string" && value.trim() !== "")
    return Number(value);
  return 0;
}
function firstColumn(row) {
  const key = Object.keys(row)[0];
  if (key === void 0)
    return "";
  const value = row[key];
  if (value === void 0 || value === null)
    return "";
  return String(value);
}
function rollbackIfOpen2(conn) {
  try {
    conn.exec("ROLLBACK");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no transaction is active/i.test(message))
      return;
    throw error;
  }
}
function isSqliteLocked(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /database is locked|database schema is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message);
}
function isDiskFullError(error) {
  if (typeof error === "object" && error !== null && "errcode" in error && Number(error.errcode) === 13) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /disk is full|database or disk is full|SQLITE_FULL|ENOSPC|no space left/i.test(message);
}
function errorText(error) {
  if (error instanceof Error)
    return error.message;
  return String(error);
}

// ../../packages/db/dist/migrations/types.js
var REPAIR_OPTIONS = ["Retry", "Export", "Report"];
var systemClock = {
  now: () => Date.now()
};

// ../../packages/db/dist/migrations/needs-repair.js
function markProjectNeedsRepair(globalDb, projectId) {
  globalDb.setProjectStatus(projectId, "needs_repair");
  return { projectId, status: "needs_repair", options: REPAIR_OPTIONS };
}
function connectGlobalBrokerDb(globalDbPath) {
  return {
    setProjectStatus(projectId, status) {
      const conn = openNodeSqliteConnection(globalDbPath, { readOnly: false, targetDb: "global" });
      try {
        const result = conn.prepare("UPDATE projects SET status = ? WHERE id = ?").run(status, projectId);
        if (result.changes !== 1) {
          throw new Error(`Project "${projectId}" was not found in global.db.projects`);
        }
      } finally {
        conn.close();
      }
    },
    registerBackupCasPins(pin) {
      if (pin.hashes.length === 0)
        return;
      const conn = openNodeSqliteConnection(globalDbPath, { readOnly: false, targetDb: "global" });
      try {
        const insert = conn.prepare("INSERT OR IGNORE INTO cas_pins(hash, holder_kind, holder_id, pinned_at) VALUES(?, 'backup', ?, ?)");
        conn.exec("BEGIN IMMEDIATE");
        try {
          for (const hash of pin.hashes) {
            insert.run(hash, pin.backupId, pin.pinnedAt);
          }
          conn.exec("COMMIT");
        } catch (error) {
          try {
            conn.exec("ROLLBACK");
          } catch (rollbackError) {
            throw new Error(`cas_pins insert failed (${error instanceof Error ? error.message : String(error)}); rollback failed (${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)})`);
          }
          throw error;
        }
      } finally {
        conn.close();
      }
    }
  };
}
function readArtifactHashes(conn) {
  if (!tableExists(conn, "artifacts"))
    return [];
  const rows = conn.prepare("SELECT DISTINCT hash AS hash FROM artifacts WHERE hash IS NOT NULL AND hash <> ''").all();
  const hashes = [];
  for (const row of rows) {
    if (typeof row.hash === "string" && row.hash.length > 0)
      hashes.push(row.hash);
  }
  return hashes;
}

// ../../packages/db/dist/migrations/runner.js
import fs4 from "node:fs";
import path6 from "node:path";

// ../../packages/db/dist/migrations/backup.js
import fs3 from "node:fs";
import path5 from "node:path";
var RETRYABLE_RENAME = /* @__PURE__ */ new Set(["EPERM", "EBUSY", "EACCES"]);
function bytesNeededForVacuum(pageCount, freelistCount, pageSize) {
  const pages = Math.max(1, pageCount - Math.max(0, freelistCount));
  const size = pageSize > 0 ? pageSize : 4096;
  return pages * size;
}
function vacuumBytesNeeded(conn) {
  return bytesNeededForVacuum(readPragmaNumber(conn, "page_count"), readPragmaNumber(conn, "freelist_count"), readPragmaNumber(conn, "page_size"));
}
function statfsAvailableBytes(directory) {
  const stats = fs3.statfsSync(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}
var statfsDiskSpace = {
  availableBytes: statfsAvailableBytes
};
function assertDiskSpace(input2) {
  const bytesAvailable = input2.diskSpace.availableBytes(input2.directory);
  if (!Number.isFinite(bytesAvailable) || bytesAvailable < input2.bytesNeeded) {
    throw new InsufficientDiskSpaceError({
      dbPath: input2.dbPath,
      bytesNeeded: input2.bytesNeeded,
      bytesAvailable: Number.isFinite(bytesAvailable) ? bytesAvailable : 0
    });
  }
}
function diskProbeDirectory(backupsDir, dbPath) {
  let current = backupsDir;
  while (!fs3.existsSync(current)) {
    const parent = path5.dirname(current);
    if (parent === current)
      return path5.dirname(dbPath);
    current = parent;
  }
  return current;
}
function preMigrationBackupName(oldVersion, newVersion, timestamp) {
  return `pre-migration-v${oldVersion}-to-v${newVersion}-${timestamp}.db`;
}
function listPreMigrationBackups(backupsDir) {
  if (!fs3.existsSync(backupsDir))
    return [];
  const names = fs3.readdirSync(backupsDir, { withFileTypes: true });
  const files = [];
  for (const entry of names) {
    if (!entry.isFile())
      continue;
    if (!entry.name.startsWith("pre-migration-") || !entry.name.endsWith(".db"))
      continue;
    files.push(path5.join(backupsDir, entry.name));
  }
  files.sort((left, right) => left.localeCompare(right));
  return files;
}
function listDailyBackups(backupsDir, targetDb) {
  if (!fs3.existsSync(backupsDir))
    return [];
  const prefix = targetDb ? `daily-${targetDb}-` : "daily-";
  const files = [];
  for (const entry of fs3.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!entry.isFile())
      continue;
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith(".db"))
      continue;
    files.push(path5.join(backupsDir, entry.name));
  }
  files.sort((left, right) => left.localeCompare(right));
  return files;
}
function errorCode2(error) {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "";
}
async function renameWithRetry(from, to, deps) {
  const rename = deps?.rename ?? ((source, dest) => fs3.renameSync(source, dest));
  const sleep2 = deps?.sleep ?? delay;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode2(error));
      if (!retry || attempt === maxAttempts)
        throw error;
      const wait = Math.min(1e3, 50 * 2 ** (attempt - 1));
      await sleep2(wait);
    }
  }
}
async function removeWithRetry(file) {
  if (!fs3.existsSync(file))
    return;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs3.rmSync(file, { force: true });
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode2(error));
      if (!retry || attempt === maxAttempts)
        throw error;
      await delay(Math.min(1e3, 50 * 2 ** (attempt - 1)));
    }
  }
}
async function removeSidecars(dbPath) {
  await removeWithRetry(`${dbPath}-wal`);
  await removeWithRetry(`${dbPath}-shm`);
  await removeWithRetry(`${dbPath}-journal`);
}
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
function assertDatabaseFileHealthy(dbPath, targetDb = "state") {
  const factory = createNodeSqliteConnectionFactory();
  const conn = factory.open(dbPath, { readOnly: true, targetDb });
  try {
    const rows = conn.prepare("PRAGMA quick_check").all();
    const failures = [];
    for (const row of rows) {
      const value = row.quick_check;
      const text2 = value === void 0 || value === null ? "" : String(value);
      if (text2 !== "ok")
        failures.push(text2);
    }
    if (rows.length === 0 || failures.length > 0) {
      throw new BackupVerificationError(dbPath, failures.join("; ") || "quick_check returned no rows");
    }
  } finally {
    conn.close();
  }
}
function vacuumInto(conn, destination, targetDb, bytesNeeded = 0) {
  fs3.mkdirSync(path5.dirname(destination), { recursive: true });
  try {
    conn.exec(`VACUUM INTO ${sqlitePath(destination)}`);
    if (!fs3.existsSync(destination) || fs3.statSync(destination).size <= 0) {
      throw new BackupVerificationError(destination, "VACUUM INTO did not create a non-empty file");
    }
    assertDatabaseFileHealthy(destination, targetDb);
  } catch (error) {
    fs3.rmSync(destination, { force: true });
    if (error instanceof BackupVerificationError)
      throw error;
    if (isDiskFullError(error)) {
      throw new InsufficientDiskSpaceError({
        dbPath: destination,
        bytesNeeded,
        bytesAvailable: 0
      });
    }
    throw new BackupVerificationError(destination, errorText(error), { cause: error });
  }
}
async function restoreVacuumBackup(livePath, backupPath) {
  if (!fs3.existsSync(backupPath)) {
    throw new BackupVerificationError(backupPath, "backup file is missing");
  }
  const tempPath = `${livePath}.restore.tmp`;
  fs3.rmSync(tempPath, { force: true });
  fs3.copyFileSync(backupPath, tempPath);
  await removeSidecars(livePath);
  await renameWithRetry(tempPath, livePath);
  await removeSidecars(livePath);
  const live = fs3.readFileSync(livePath);
  const backup = fs3.readFileSync(backupPath);
  if (!live.equals(backup)) {
    throw new BackupVerificationError(livePath, "restored file is not a bit-for-bit copy of the VACUUM INTO backup");
  }
}
function sleepSync2(ms) {
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
}
function renameSyncWithRetry(from, to) {
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs3.renameSync(from, to);
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode2(error));
      if (!retry || attempt === maxAttempts)
        throw error;
      sleepSync2(Math.min(1e3, 50 * 2 ** (attempt - 1)));
    }
  }
}
function removeSyncWithRetry(file) {
  if (!fs3.existsSync(file))
    return;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs3.rmSync(file, { force: true });
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode2(error));
      if (!retry || attempt === maxAttempts)
        throw error;
      sleepSync2(Math.min(1e3, 50 * 2 ** (attempt - 1)));
    }
  }
}
function removeSidecarsSync(dbPath) {
  removeSyncWithRetry(`${dbPath}-wal`);
  removeSyncWithRetry(`${dbPath}-shm`);
  removeSyncWithRetry(`${dbPath}-journal`);
}
function restoreVacuumBackupSync(livePath, backupPath) {
  if (!fs3.existsSync(backupPath)) {
    throw new BackupVerificationError(backupPath, "backup file is missing");
  }
  const tempPath = `${livePath}.restore.tmp`;
  fs3.rmSync(tempPath, { force: true });
  fs3.copyFileSync(backupPath, tempPath);
  removeSidecarsSync(livePath);
  renameSyncWithRetry(tempPath, livePath);
  removeSidecarsSync(livePath);
  const live = fs3.readFileSync(livePath);
  const backup = fs3.readFileSync(backupPath);
  if (!live.equals(backup)) {
    throw new BackupVerificationError(livePath, "restored file is not a bit-for-bit copy of the VACUUM INTO backup");
  }
}

// ../../packages/db/dist/migrations/rebuild.js
var FTS_PENDING_META_KEY = "ef_migration_fts_pending";
var recoveryBackups = /* @__PURE__ */ new WeakMap();
var rebuildAuditHooks = /* @__PURE__ */ new WeakMap();
function setRecoveryBackupPath(conn, backupPath) {
  recoveryBackups.set(conn, backupPath);
}
function attachRebuildAuditHook(conn, hook) {
  rebuildAuditHooks.set(conn, hook);
}
function clearRebuildAuditHook(conn) {
  rebuildAuditHooks.delete(conn);
}
function assertNodesIntegerPrimaryKey(conn) {
  if (!tableExists(conn, "nodes"))
    return;
  const columns = conn.prepare("PRAGMA table_info(nodes)").all();
  const nid = columns.find((column) => column.name === "nid");
  const type = typeof nid?.type === "string" ? nid.type.toUpperCase() : "";
  const pk = typeof nid?.pk === "number" || typeof nid?.pk === "bigint" ? Number(nid.pk) : 0;
  if (type !== "INTEGER" || pk < 1) {
    throw new SchemaInvariantError("nodes.nid INTEGER PRIMARY KEY is required so VACUUM cannot desynchronize FTS rowids");
  }
}
function assertQuickCheck(conn) {
  const rows = conn.prepare("PRAGMA quick_check").all();
  const failures = rows.map((row) => firstColumn(row)).filter((value) => value !== "ok");
  if (rows.length === 0 || failures.length > 0) {
    throw new IntegrityCheckError(failures.length > 0 ? failures : ["quick_check returned no rows"]);
  }
}
function assertForeignKeyCheck(conn) {
  const rows = conn.prepare("PRAGMA foreign_key_check").all();
  if (rows.length > 0)
    throw new ForeignKeyIntegrityError(rows);
}
function clearSearchRebuildPending(conn) {
  if (!tableExists(conn, "meta"))
    return;
  conn.prepare("DELETE FROM meta WHERE key = ?").run(FTS_PENDING_META_KEY);
}
function readSearchRebuildPending(conn) {
  if (!tableExists(conn, "meta"))
    return null;
  const row = conn.prepare("SELECT value FROM meta WHERE key = ?").get(FTS_PENDING_META_KEY);
  const value = row?.value;
  return typeof value === "string" && value.length > 0 ? value : null;
}
function rebuildNodesSearchIndexes(conn) {
  if (!tableExists(conn, "nodes") || !tableExists(conn, "kb_words") || !tableExists(conn, "kb_ident"))
    return;
  conn.exec("INSERT INTO kb_ident(kb_ident) VALUES('rebuild')");
  conn.exec("INSERT INTO kb_words(kb_words) VALUES('delete-all')");
  conn.exec(`INSERT INTO kb_words(rowid, title, body)
     SELECT nid, ef_search_text(title), ef_search_text(text || ' ' || fields) FROM nodes`);
  verifyNodesSearchIndexes(conn);
}
function verifyNodesSearchIndexes(conn) {
  if (!tableExists(conn, "nodes") || !tableExists(conn, "kb_words") || !tableExists(conn, "kb_ident"))
    return;
  const nodes = countRows(conn, "SELECT count(*) AS c FROM nodes");
  const words = countRows(conn, "SELECT count(*) AS c FROM kb_words");
  const ident = countRows(conn, "SELECT count(*) AS c FROM kb_ident");
  if (words !== nodes || ident !== nodes) {
    throw new SearchIndexDriftError(`search index counts drifted after rebuild: nodes=${nodes}, kb_words=${words}, kb_ident=${ident}`);
  }
  const missingWords = countRows(conn, "SELECT count(*) AS c FROM nodes n WHERE NOT EXISTS (SELECT 1 FROM kb_words w WHERE w.rowid = n.nid)");
  const missingIdent = countRows(conn, "SELECT count(*) AS c FROM nodes n WHERE NOT EXISTS (SELECT 1 FROM kb_ident k WHERE k.rowid = n.nid AND k.id = n.id)");
  if (missingWords !== 0 || missingIdent !== 0) {
    throw new SearchIndexDriftError(`search index rowids drifted: missing kb_words=${missingWords}, missing kb_ident=${missingIdent}`);
  }
  assertCamelCaseHits(conn);
  assertTrigramHits(conn);
}
function countRows(conn, sql) {
  const row = conn.prepare(sql).get();
  const value = row?.c;
  if (typeof value === "bigint")
    return Number(value);
  if (typeof value === "number")
    return value;
  return 0;
}
function camelCaseFragments(title) {
  const raw = new Set(title.split(/\s+/).map((token) => token.toLowerCase()).filter((token) => token.length > 0));
  const produced = efSearchText(title).split(/\s+/).map((token) => token.toLowerCase()).filter((token) => token.length > 2 && /^[a-z0-9]+$/.test(token) && !raw.has(token));
  return [...new Set(produced)];
}
function assertCamelCaseHits(conn) {
  const samples = conn.prepare("SELECT id, title FROM nodes WHERE title GLOB '*[a-z][A-Z]*' LIMIT 5").all();
  for (const sample of samples) {
    const id = typeof sample.id === "string" ? sample.id : "";
    const title = typeof sample.title === "string" ? sample.title : "";
    const fragments = camelCaseFragments(title);
    const left = fragments[0];
    const right = fragments[1] ?? fragments[0];
    if (left === void 0 || right === void 0)
      continue;
    const match = left === right ? left : `${left} AND ${right}`;
    const hits = conn.prepare("SELECT n.id AS id FROM kb_words w JOIN nodes n ON n.nid = w.rowid WHERE kb_words MATCH ?").all(match);
    if (!hits.some((hit) => hit.id === id)) {
      throw new SearchIndexDriftError(`camelCase query "${match}" did not find node ${id}`);
    }
  }
}
function assertTrigramHits(conn) {
  const samples = conn.prepare("SELECT id FROM nodes WHERE length(id) >= 4 LIMIT 5").all();
  for (const sample of samples) {
    const id = typeof sample.id === "string" ? sample.id : "";
    if (id.length < 4)
      continue;
    const needle = id.slice(0, 4);
    const hits = conn.prepare("SELECT id FROM kb_ident WHERE id LIKE '%' || ? || '%'").all(needle);
    if (!hits.some((hit) => hit.id === id)) {
      throw new SearchIndexDriftError(`trigram/LIKE query "${needle}" did not find node ${id}`);
    }
  }
}

// ../../packages/db/dist/migrations/runner.js
var DEFAULT_READER_TIMEOUT_MS = 5e3;
var UNPARKED_TASK_STATES = "('LEASED','CODING','STATIC_AUDIT','CLEAN_VERIFY')";
var MigrationRunner = class {
  options;
  constructor(options) {
    this.options = options;
    validateMigrationRegistry(options.migrations, options.baselineSchemaVersion ?? PRODUCTION_SCHEMA_VERSION);
  }
  /** Daemon startup migrates global.db only and does not open project databases. */
  migrateOnStartup() {
    return this.migrateGlobalDatabase();
  }
  async migrateGlobalDatabase() {
    const outcome = await migrateDatabase(this.commonOptions(this.options.globalDbPath, "global"));
    if (!outcome.ok) {
      throw new MigrationFailedError("global.db migration cannot be isolated as needs_repair", {
        cause: outcome,
        backupPath: outcome.backupPath,
        restored: true
      });
    }
    return outcome;
  }
  /** Lazy per-project migration. A failure isolates that project and leaves the others running. */
  migrateProject(project) {
    return migrateDatabase({
      ...this.commonOptions(project.stateDbPath, "state"),
      projectId: project.id,
      globalDb: this.options.globalDb,
      ...project.backupsDir !== void 0 ? { backupsDir: project.backupsDir } : {}
    });
  }
  /** Same lazy path as `migrateProject`, named for the open-project call site. */
  openProject(project) {
    return this.migrateProject(project);
  }
  /**
   * Forward-migrate an already open writer connection.
   * The caller closes `conn`. This method closes it only when a failed
   * migration must restore the pre-upgrade backup over the live file.
   */
  migrateToLatest(conn, target) {
    const baseline = this.options.baselineSchemaVersion ?? PRODUCTION_SCHEMA_VERSION;
    const maxKnown = maxKnownSchemaVersion(this.options.migrations, target.targetDb, baseline);
    const clock = this.options.clock ?? systemClock;
    const diskSpace = this.options.diskSpace ?? statfsDiskSpace;
    const backupsDir = target.backupsDir ?? path6.join(path6.dirname(target.dbPath), "backups");
    let userVersion = readUserVersion(conn);
    if (target.targetDb === "code-index" && userVersion === 0 && tableExists(conn, "indexed_commits")) {
      stampCodeIndexBaseline(conn, this.options.appVersion, clock.now());
      userVersion = readUserVersion(conn);
    }
    if (!Number.isSafeInteger(userVersion) || userVersion < 0) {
      throw new SchemaVersionGapError(target.dbPath, userVersion, baseline);
    }
    if (userVersion > maxKnown) {
      throw new DatabaseNewerThanAppError({
        dbPath: target.dbPath,
        userVersion,
        maxKnownVersion: maxKnown,
        backupPaths: listPreMigrationBackups(backupsDir)
      });
    }
    if (userVersion < baseline) {
      throw new SchemaVersionGapError(target.dbPath, userVersion, baseline);
    }
    const pending = pendingMigrations(this.options.migrations, target.targetDb, userVersion);
    const pendingSearchBackup = readSearchRebuildPending(conn);
    if (pending.length === 0 && pendingSearchBackup === null) {
      return success(target.targetDb, userVersion, userVersion, null, []);
    }
    if (target.targetDb === "state" && !target.projectId) {
      throw new Error("State database migration requires a project id");
    }
    const drained = this.options.readers.drainAndClose(this.options.readerDrainTimeoutMs ?? DEFAULT_READER_TIMEOUT_MS);
    if (isPromise(drained)) {
      throw new ReadersActiveError("migrateToLatest requires readers to drain synchronously", {
        dbPath: target.dbPath
      });
    }
    if (pending.length > 0 || pendingSearchBackup !== null) {
      assertWorkParked(conn, target.dbPath);
    }
    const bytesNeeded = vacuumBytesNeeded(conn);
    if (pending.length > 0) {
      assertDiskSpace({
        dbPath: target.dbPath,
        directory: diskProbeDirectory(backupsDir, target.dbPath),
        bytesNeeded,
        diskSpace
      });
    }
    const fromVersion = userVersion;
    const applied = [];
    let migrationBackup = null;
    let resumeBackup = null;
    let startedMutation = false;
    let locked = false;
    try {
      acquireExclusiveWriterLock(conn, target.dbPath);
      locked = true;
      if (pendingSearchBackup !== null) {
        resumeBackup = pendingSearchBackup;
        setRecoveryBackupPath(conn, pendingSearchBackup);
        rebuildNodesSearchIndexes(conn);
        clearSearchRebuildPending(conn);
        resumeBackup = null;
      }
      if (pending.length > 0) {
        const lastPending = pending[pending.length - 1];
        if (!lastPending)
          throw new SchemaInvariantError("pending migration list was empty");
        const backupPath = allocateBackupPath(backupsDir, fromVersion, lastPending.version, clock.now());
        vacuumInto(conn, backupPath, target.targetDb, bytesNeeded);
        migrationBackup = backupPath;
        if (target.targetDb === "state" && target.projectId) {
          const hashes = readArtifactHashes(conn);
          this.options.globalDb.registerBackupCasPins({
            projectId: target.projectId,
            backupId: `${target.projectId}-backup-${path6.basename(backupPath)}`,
            hashes,
            pinnedAt: clock.now()
          });
        }
        setRecoveryBackupPath(conn, backupPath);
        startedMutation = true;
        for (const migration of pending) {
          const appliedAt = clock.now();
          applyMigration(conn, migration, this.options.appVersion, appliedAt);
          applied.push({
            version: migration.version,
            name: migration.name,
            kind: migration.kind,
            appVersion: this.options.appVersion,
            appliedAt
          });
        }
        assertQuickCheck(conn);
        assertForeignKeyCheck(conn);
        assertNodesIntegerPrimaryKey(conn);
      }
      const toVersion = readUserVersion(conn);
      releaseExclusiveWriterLock(conn);
      locked = false;
      return success(target.targetDb, fromVersion, toVersion, migrationBackup, applied);
    } catch (error) {
      if (locked) {
        try {
          rollbackIfOpen2(conn);
        } catch (rollbackError) {
          void rollbackError;
        }
        try {
          releaseExclusiveWriterLock(conn);
        } catch (unlockError) {
          void unlockError;
        }
      }
      const restoreFrom = startedMutation ? migrationBackup : resumeBackup;
      if (restoreFrom === null)
        throw error;
      try {
        conn.close();
      } catch (closeError) {
        void closeError;
      }
      try {
        restoreVacuumBackupSync(target.dbPath, restoreFrom);
      } catch (restoreError) {
        throw new MigrationFailedError(`Migration failed and the pre-migration backup could not be restored: ${errorText(restoreError)}`, { cause: error, backupPath: restoreFrom, restored: false });
      }
      throw new MigrationFailedError(errorText(error), {
        cause: error,
        backupPath: restoreFrom,
        restored: true
      });
    }
  }
  commonOptions(dbPath, targetDb) {
    return {
      dbPath,
      targetDb,
      migrations: this.options.migrations,
      appVersion: this.options.appVersion,
      readers: this.options.readers,
      ...this.options.baselineSchemaVersion !== void 0 ? { baselineSchemaVersion: this.options.baselineSchemaVersion } : {},
      ...this.options.readerDrainTimeoutMs !== void 0 ? { readerDrainTimeoutMs: this.options.readerDrainTimeoutMs } : {},
      ...this.options.clock !== void 0 ? { clock: this.options.clock } : {},
      ...this.options.diskSpace !== void 0 ? { diskSpace: this.options.diskSpace } : {},
      ...this.options.connectionFactory !== void 0 ? { connectionFactory: this.options.connectionFactory } : {}
    };
  }
};
async function migrateDatabase(options) {
  if (typeof options.dbPath !== "string" || options.dbPath.trim() === "") {
    throw new Error("migrateDatabase requires a database path");
  }
  if (typeof options.appVersion !== "string" || options.appVersion.trim() === "") {
    throw new Error("migrateDatabase requires an app version");
  }
  const baseline = options.baselineSchemaVersion ?? PRODUCTION_SCHEMA_VERSION;
  validateMigrationRegistry(options.migrations, baseline);
  const maxKnown = maxKnownSchemaVersion(options.migrations, options.targetDb, baseline);
  const clock = options.clock ?? systemClock;
  const diskSpace = options.diskSpace ?? statfsDiskSpace;
  const factory = options.connectionFactory ?? createNodeSqliteConnectionFactory();
  const backupsDir = options.backupsDir ?? path6.join(path6.dirname(options.dbPath), "backups");
  const timeoutMs = options.readerDrainTimeoutMs ?? DEFAULT_READER_TIMEOUT_MS;
  const preview = factory.open(options.dbPath, { readOnly: true, targetDb: options.targetDb });
  let userVersion;
  let pending;
  let pendingSearchBackup;
  let bytesNeeded;
  try {
    userVersion = readUserVersion(preview);
    if (!Number.isSafeInteger(userVersion) || userVersion < 0) {
      throw new SchemaVersionGapError(options.dbPath, userVersion, baseline);
    }
    if (userVersion > maxKnown) {
      throw new DatabaseNewerThanAppError({
        dbPath: options.dbPath,
        userVersion,
        maxKnownVersion: maxKnown,
        backupPaths: listPreMigrationBackups(backupsDir)
      });
    }
    if (userVersion < baseline) {
      throw new SchemaVersionGapError(options.dbPath, userVersion, baseline);
    }
    pending = pendingMigrations(options.migrations, options.targetDb, userVersion);
    pendingSearchBackup = readSearchRebuildPending(preview);
    bytesNeeded = vacuumBytesNeeded(preview);
    if (pending.length > 0 || pendingSearchBackup !== null) {
      assertWorkParked(preview, options.dbPath);
    }
  } finally {
    preview.close();
  }
  if (pending.length === 0 && pendingSearchBackup === null) {
    return success(options.targetDb, userVersion, userVersion, null, []);
  }
  if (options.targetDb === "state" && options.rehearsal !== true) {
    if (!options.globalDb || !options.projectId) {
      throw new Error("State database migration requires a GlobalBrokerDb and project id");
    }
  }
  await drainReaders(options.readers, timeoutMs, options.dbPath);
  if (pending.length > 0) {
    assertDiskSpace({
      dbPath: options.dbPath,
      directory: diskProbeDirectory(backupsDir, options.dbPath),
      bytesNeeded,
      diskSpace
    });
  }
  const fromVersion = userVersion;
  const applied = [];
  let write;
  let migrationBackup = null;
  let resumeBackup = null;
  let startedMutation = false;
  try {
    write = factory.open(options.dbPath, { readOnly: false, targetDb: options.targetDb });
    acquireExclusiveWriterLock(write, options.dbPath);
    if (pendingSearchBackup !== null) {
      resumeBackup = pendingSearchBackup;
      setRecoveryBackupPath(write, pendingSearchBackup);
      rebuildNodesSearchIndexes(write);
      clearSearchRebuildPending(write);
      resumeBackup = null;
    }
    if (pending.length > 0) {
      const lastPending = pending[pending.length - 1];
      if (!lastPending)
        throw new SchemaInvariantError("pending migration list was empty");
      const backupPath = allocateBackupPath(backupsDir, fromVersion, lastPending.version, clock.now());
      vacuumInto(write, backupPath, options.targetDb, bytesNeeded);
      migrationBackup = backupPath;
      if (options.targetDb === "state" && options.rehearsal !== true && options.globalDb && options.projectId) {
        const hashes = readArtifactHashes(write);
        options.globalDb.registerBackupCasPins({
          projectId: options.projectId,
          backupId: `${options.projectId}-backup-${path6.basename(backupPath)}`,
          hashes,
          pinnedAt: clock.now()
        });
      }
      setRecoveryBackupPath(write, backupPath);
      startedMutation = true;
      for (const migration of pending) {
        const appliedAt = clock.now();
        applyMigration(write, migration, options.appVersion, appliedAt);
        applied.push({
          version: migration.version,
          name: migration.name,
          kind: migration.kind,
          appVersion: options.appVersion,
          appliedAt
        });
      }
      assertQuickCheck(write);
      assertForeignKeyCheck(write);
      assertNodesIntegerPrimaryKey(write);
    }
    const toVersion = readUserVersion(write);
    releaseExclusiveWriterLock(write);
    write.close();
    write = void 0;
    return success(options.targetDb, fromVersion, toVersion, migrationBackup, applied);
  } catch (error) {
    if (write) {
      try {
        rollbackIfOpen2(write);
      } catch (rollbackError) {
        void rollbackError;
      }
      try {
        releaseExclusiveWriterLock(write);
      } catch (unlockError) {
        void unlockError;
      }
      write.close();
      write = void 0;
    }
    const restoreFrom = startedMutation ? migrationBackup : resumeBackup;
    if (restoreFrom === null)
      throw error;
    try {
      await restoreVacuumBackup(options.dbPath, restoreFrom);
    } catch (restoreError) {
      if (options.targetDb === "state" && options.rehearsal !== true && options.globalDb && options.projectId) {
        try {
          markProjectNeedsRepair(options.globalDb, options.projectId);
        } catch (statusError) {
          void statusError;
        }
      }
      throw new MigrationFailedError(`Migration failed and the pre-migration backup could not be restored: ${errorText(restoreError)}`, { cause: error, backupPath: restoreFrom, restored: false });
    }
    if (options.targetDb === "state" && options.rehearsal !== true && options.globalDb && options.projectId) {
      markProjectNeedsRepair(options.globalDb, options.projectId);
      return {
        ok: false,
        status: "needs_repair",
        options: REPAIR_OPTIONS,
        projectId: options.projectId,
        backupPath: restoreFrom,
        message: errorText(error)
      };
    }
    throw new MigrationFailedError(errorText(error), {
      cause: error,
      backupPath: restoreFrom,
      restored: true
    });
  } finally {
    write?.close();
  }
}
function isPromise(value) {
  return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}
function stampCodeIndexBaseline(conn, appVersion, appliedAt) {
  conn.exec("BEGIN IMMEDIATE");
  try {
    conn.exec(SCHEMA_MIGRATIONS_DDL);
    conn.prepare("INSERT OR IGNORE INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES (1, ?, 'additive', ?, ?)").run(CODE_INDEX_BASELINE_NAME, appVersion, appliedAt);
    setUserVersion(conn, 1);
    conn.exec("COMMIT");
  } catch (error) {
    rollbackIfOpen2(conn);
    throw error;
  }
}
function success(targetDb, fromVersion, toVersion, backupPath, applied) {
  return { ok: true, targetDb, fromVersion, toVersion, backupPath, applied };
}
function applyMigration(conn, migration, appVersion, appliedAt) {
  if (migration.kind === "rebuild") {
    let recorded = false;
    attachRebuildAuditHook(conn, () => {
      migration.check?.(conn);
      recordMigration(conn, migration, appVersion, appliedAt);
      recorded = true;
    });
    try {
      migration.apply(conn);
    } catch (error) {
      rollbackIfOpen2(conn);
      throw error;
    } finally {
      clearRebuildAuditHook(conn);
    }
    if (!recorded) {
      throw new RebuildContractError(`Rebuild migration "${migration.name}" must call runTwelveStepRebuild`);
    }
    return;
  }
  conn.exec("BEGIN IMMEDIATE");
  try {
    migration.apply(conn);
    migration.check?.(conn);
    recordMigration(conn, migration, appVersion, appliedAt);
    conn.exec("COMMIT");
  } catch (error) {
    rollbackIfOpen2(conn);
    throw error;
  }
}
function recordMigration(conn, migration, appVersion, appliedAt) {
  const current = readUserVersion(conn);
  if (migration.version <= current) {
    throw new SchemaInvariantError(`Refusing to move PRAGMA user_version from ${current} to ${migration.version}`);
  }
  if (!tableExists(conn, "schema_migrations")) {
    throw new Error("schema_migrations is missing; refusing to record a migration");
  }
  conn.prepare("INSERT INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES(?, ?, ?, ?, ?)").run(migration.version, migration.name, migration.kind, appVersion, appliedAt);
  setUserVersion(conn, migration.version);
}
function assertWorkParked(conn, dbPath) {
  const active = [];
  if (tableExists(conn, "task_runtime")) {
    const rows = conn.prepare(`SELECT task, state FROM task_runtime WHERE state IN ${UNPARKED_TASK_STATES}`).all();
    for (const row of rows) {
      active.push(`task ${String(row.task)}:${String(row.state)}`);
    }
  }
  if (tableExists(conn, "attempts")) {
    const rows = conn.prepare("SELECT id, task FROM attempts WHERE state = 'running'").all();
    for (const row of rows) {
      active.push(`attempt ${String(row.id)} on ${String(row.task)}`);
    }
  }
  if (active.length > 0)
    throw new WorkNotParkedError(dbPath, active);
}
function allocateBackupPath(backupsDir, oldVersion, newVersion, timestamp) {
  fs4.mkdirSync(backupsDir, { recursive: true });
  const base = preMigrationBackupName(oldVersion, newVersion, timestamp);
  const first = path6.join(backupsDir, base);
  if (!fs4.existsSync(first))
    return first;
  for (let suffix = 2; suffix < 1e3; suffix += 1) {
    const candidate = path6.join(backupsDir, base.replace(/\.db$/, `-${suffix}.db`));
    if (!fs4.existsSync(candidate))
      return candidate;
  }
  throw new SchemaInvariantError(`Could not allocate a pre-migration backup name for ${base}`);
}
function acquireExclusiveWriterLock(conn, dbPath) {
  try {
    conn.exec("PRAGMA locking_mode = EXCLUSIVE");
    conn.exec("BEGIN IMMEDIATE");
    conn.exec("COMMIT");
  } catch (error) {
    if (isSqliteLocked(error)) {
      throw new ReadersActiveError("Exclusive migration lock could not be acquired because readers are still active", {
        cause: error,
        dbPath
      });
    }
    throw error;
  }
}
function releaseExclusiveWriterLock(conn) {
  conn.exec("PRAGMA locking_mode = NORMAL");
}
async function drainReaders(pool, timeoutMs, dbPath) {
  if (typeof pool?.drainAndClose !== "function") {
    throw new ReadersActiveError("WorkerReaderPool.drainAndClose() is required before the migration lock", {
      dbPath
    });
  }
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ReadersActiveError(`Readers did not close within ${timeoutMs} ms`, { dbPath }));
      }, timeoutMs);
      Promise.resolve().then(() => pool.drainAndClose(timeoutMs)).then(() => {
        if (timer !== void 0)
          clearTimeout(timer);
        resolve();
      }, (error) => {
        if (timer !== void 0)
          clearTimeout(timer);
        reject(error);
      });
    });
  } catch (error) {
    if (error instanceof ReadersActiveError)
      throw error;
    throw new ReadersActiveError("Readers could not be closed before migration", { cause: error, dbPath });
  } finally {
    if (timer !== void 0)
      clearTimeout(timer);
  }
}

// ../../packages/db/dist/migrations/open-upgrade.js
var detachedBroker = {
  setProjectStatus(projectId, status) {
    throw new Error(`Migration has no global broker for ${projectId} (${status})`);
  },
  registerBackupCasPins() {
    throw new Error("Migration has no global broker for backup pins");
  }
};
function backupPinBroker(globalDbPath) {
  return {
    setProjectStatus(projectId, status) {
      if (!fs5.existsSync(globalDbPath))
        return;
      try {
        connectGlobalBrokerDb(globalDbPath).setProjectStatus(projectId, status);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("was not found"))
          return;
        throw error;
      }
    },
    registerBackupCasPins(pin) {
      if (pin.hashes.length === 0 || !fs5.existsSync(globalDbPath))
        return;
      connectGlobalBrokerDb(globalDbPath).registerBackupCasPins(pin);
    }
  };
}
function upgradeDatabaseOnOpen(options) {
  if (typeof options.appVersion !== "string" || options.appVersion.trim() === "") {
    throw new Error("upgradeDatabaseOnOpen requires an app version");
  }
  const migrations = options.migrations ?? productionMigrations;
  const globalDb = options.globalDb ?? (options.targetDb === "state" && options.globalDbPath !== void 0 ? backupPinBroker(options.globalDbPath) : detachedBroker);
  const runner = new MigrationRunner({
    globalDbPath: options.globalDbPath ?? options.dbPath,
    globalDb,
    migrations,
    appVersion: options.appVersion,
    readers: {
      drainAndClose() {
        return void 0;
      }
    },
    baselineSchemaVersion: PRODUCTION_SCHEMA_VERSION,
    ...options.clock !== void 0 ? { clock: options.clock } : {}
  });
  const conn = openNodeSqliteConnection(options.dbPath, {
    readOnly: false,
    targetDb: options.targetDb
  });
  try {
    return runner.migrateToLatest(conn, {
      dbPath: options.dbPath,
      targetDb: options.targetDb,
      ...options.backupsDir !== void 0 ? { backupsDir: options.backupsDir } : {},
      ...options.projectId !== void 0 ? { projectId: options.projectId } : {}
    });
  } finally {
    conn.close();
  }
}

// ../../packages/db/dist/state-db/bootstrap.js
import fs9 from "node:fs";

// ../../packages/db/dist/state-db/rename-retry.js
import fs6 from "node:fs";
function renameWithRetry2(from, to, hooks) {
  const rename = hooks?.rename ?? fs6.renameSync;
  const sleep2 = hooks?.sleep ?? sleepMs;
  let lastError;
  for (let attempt = 0; attempt < RENAME_DELAYS_MS.length; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      const delay2 = RENAME_DELAYS_MS[attempt];
      const canRetry = attempt < RENAME_DELAYS_MS.length - 1 && delay2 !== void 0;
      if (!isRetryableRenameError(error) || !canRetry)
        throw error;
      sleep2(delay2);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("rename failed");
}
function sleepMs(milliseconds) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    void reason;
    spinWait(milliseconds);
  }
}
function isRetryableRenameError(error) {
  const code = errorCode3(error);
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}
function spinWait(milliseconds) {
  const end = Date.now() + milliseconds;
  let now = Date.now();
  while (now < end) {
    now = Date.now();
  }
}
function errorCode3(error) {
  if (!error || typeof error !== "object" || !("code" in error))
    return void 0;
  const code = error.code;
  return typeof code === "string" ? code : void 0;
}

// ../../packages/db/dist/state-db/sqlite-session.js
import fs8 from "node:fs";
import { DatabaseSync as DatabaseSync3 } from "node:sqlite";

// ../../packages/db/dist/state-db/writer-lock.js
import fs7 from "node:fs";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";
var ExclusiveWriterLock = class _ExclusiveWriterLock {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  static tryAcquire(lockPath) {
    const opened = openLockConnection(lockPath);
    if (opened === "busy")
      return "busy";
    try {
      opened.exec("PRAGMA busy_timeout = 0");
      opened.exec("PRAGMA journal_mode = DELETE");
      opened.exec("BEGIN IMMEDIATE");
      return new _ExclusiveWriterLock(opened);
    } catch (error) {
      closeQuietly2(opened);
      if (isSqliteBusy2(error))
        return "busy";
      throw error;
    }
  }
  release() {
    const connection = this.connection;
    if (!connection)
      return;
    this.connection = null;
    try {
      connection.exec("ROLLBACK");
    } catch (error) {
      if (!isNoTransaction(error) && !isSqliteBusy2(error)) {
        closeQuietly2(connection);
        return;
      }
    }
    closeQuietly2(connection);
  }
};
function openLockConnection(lockPath) {
  try {
    return new DatabaseSync2(lockPath, { timeout: 0, readBigInts: false });
  } catch (error) {
    if (isSqliteBusy2(error))
      return "busy";
    if (!isNotDatabase(error))
      throw error;
  }
  if (!removeLockFile(lockPath))
    return "busy";
  try {
    return new DatabaseSync2(lockPath, { timeout: 0, readBigInts: false });
  } catch (error) {
    if (isSqliteBusy2(error) || isNotDatabase(error))
      return "busy";
    throw error;
  }
}
function removeLockFile(lockPath) {
  const paths = [lockPath, `${lockPath}-journal`, `${lockPath}-wal`, `${lockPath}-shm`];
  for (const filePath of paths) {
    try {
      fs7.rmSync(filePath, { force: true });
    } catch (error) {
      const code = errorCode4(error);
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES")
        return false;
      throw error;
    }
  }
  return true;
}
function closeQuietly2(connection) {
  try {
    connection.close();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not open|already closed/i.test(message))
      return;
  }
}
function isSqliteBusy2(error) {
  const code = sqliteErrorCode(error);
  if (code === 5 || code === 6)
    return true;
  return /database is locked|database is busy/i.test(errorMessage2(error));
}
function isNotDatabase(error) {
  if (sqliteErrorCode(error) === 26)
    return true;
  return /file is not a database|not a database/i.test(errorMessage2(error));
}
function isNoTransaction(error) {
  return /no transaction is active/i.test(errorMessage2(error));
}
function sqliteErrorCode(error) {
  if (!error || typeof error !== "object" || !("errcode" in error))
    return void 0;
  const value = error.errcode;
  if (typeof value !== "number" || !Number.isInteger(value))
    return void 0;
  return value & 255;
}
function errorMessage2(error) {
  return error instanceof Error ? error.message : String(error);
}
function errorCode4(error) {
  if (!error || typeof error !== "object" || !("code" in error))
    return void 0;
  const code = error.code;
  return typeof code === "string" ? code : void 0;
}

// ../../packages/db/dist/state-db/sqlite-session.js
var StateConnection = class {
  driver;
  mode;
  constructor(driver, mode) {
    this.driver = driver;
    this.mode = mode;
  }
  exec(sql) {
    this.driver.exec(sql);
  }
  get(sql, params = []) {
    return this.driver.get(sql, params);
  }
  all(sql, params = []) {
    return this.driver.all(sql, params);
  }
  run(sql, params = []) {
    this.driver.run(sql, params);
  }
  pragmaValue(name) {
    if (!/^[a-z0-9_]+$/i.test(name)) {
      throw new Error(`Unsupported pragma ${name}.`);
    }
    return firstCell(this.driver.pragma(name));
  }
  pragmaText(name) {
    const value = this.pragmaValue(name);
    return value === void 0 || value === null ? "" : String(value);
  }
  pragmaInteger(name) {
    return asSafeInteger(this.pragmaValue(name), name);
  }
  immediate(work) {
    return this.driver.transaction(work);
  }
  checkpointTruncate() {
    this.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  close(options) {
    this.driver.close(options);
  }
};
function openStateConnection(filePath, mode) {
  const driver = openDatabase({
    location: filePath,
    role: "state",
    access: mode === "readonly" ? "readonly" : "writer"
  });
  return new StateConnection(driver, mode);
}
function loadStateSchemaSql(schemaPath = resolveCanonicalSqlAsset("stateSql")) {
  return fs8.readFileSync(schemaPath, "utf8");
}
function probeUserVersion(filePath) {
  const db = new DatabaseSync3(filePath, {
    readOnly: true,
    readBigInts: false,
    timeout: WRITER_BUSY_TIMEOUT_MS,
    limits: { attach: 0 }
  });
  try {
    db.exec("PRAGMA query_only = ON");
    const row = db.prepare("PRAGMA user_version").get();
    const value = row ? Object.values(row)[0] : 0;
    return asSafeInteger(value, "user_version");
  } finally {
    db.close();
  }
}
function readIntegrityReport(connection, kind) {
  const rows = connection.all(`PRAGMA ${kind}`);
  if (rows.length === 0)
    return "";
  return rows.map((row) => {
    const value = Object.values(row)[0];
    return value === void 0 || value === null ? "" : String(value);
  }).join("\n");
}
function integrityReportOk(report) {
  if (report.length === 0)
    return false;
  return report.split("\n").every((line) => line === "ok");
}
function assertSchemaViews(connection) {
  for (const view of SCHEMA_VIEWS) {
    connection.get(`SELECT 1 AS ok FROM ${view} LIMIT 1`);
  }
}
function asSafeInteger(value, label) {
  if (typeof value === "number" && Number.isSafeInteger(value))
    return value;
  if (typeof value === "bigint" && value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)) {
    return Number(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed))
      return parsed;
  }
  throw new Error(`${label} is not a safe integer.`);
}
function classifyWriteFailure(error) {
  const code = sqliteErrorCode(error);
  if (code === 13 || code === 10)
    return "disk";
  if (code === 11 || code === 26)
    return "corrupt";
  const message = error instanceof Error ? error.message : String(error);
  if (/disk is full|database or disk is full|disk i\/o error|SQLITE_FULL|SQLITE_IOERR/i.test(message)) {
    return "disk";
  }
  if (/malformed|corrupt|not a database/i.test(message))
    return "corrupt";
  return "other";
}

// ../../packages/db/dist/state-db/bootstrap.js
function bootstrapStateDatabase(request) {
  if (!Number.isSafeInteger(request.supportedSchemaVersion) || request.supportedSchemaVersion < 1) {
    throw new Error("Supported schema version must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(request.nowMs)) {
    throw new Error("Bootstrap timestamp must be a safe integer.");
  }
  discardSqliteFile(request.tempPath);
  const connection = openStateConnection(request.tempPath, "readwrite");
  try {
    connection.immediate(() => {
      connection.exec(loadStateSchemaSql());
      seedFreshDatabase(connection, request);
      connection.exec(`PRAGMA user_version = ${request.supportedSchemaVersion}`);
      verifyFreshDatabase(connection, request);
    });
    connection.checkpointTruncate();
  } catch (error) {
    closeQuietly3(connection);
    discardSqliteFile(request.tempPath);
    throw error;
  }
  closeQuietly3(connection);
  discardSidecars(request.tempPath);
  tightenDatabasePermissions(request.tempPath);
  try {
    request.beforePublish?.();
    if (fs9.existsSync(request.databasePath)) {
      throw new Error(`Refusing to replace existing database at ${request.databasePath}.`);
    }
    renameWithRetry2(request.tempPath, request.databasePath);
  } catch (error) {
    discardSqliteFile(request.tempPath);
    throw error;
  }
  discardSidecars(request.tempPath);
  tightenDatabasePermissions(request.databasePath);
}
function discardSqliteFile(filePath) {
  fs9.rmSync(filePath, { force: true });
  discardSidecars(filePath);
}
function discardSidecars(filePath) {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    fs9.rmSync(`${filePath}${suffix}`, { force: true });
  }
}
function seedFreshDatabase(connection, request) {
  insertMeta(connection, META_KEYS.projectId, request.projectId);
  insertMeta(connection, META_KEYS.streamEpoch, String(INITIAL_STREAM_EPOCH));
  insertMeta(connection, META_KEYS.lastRev, String(INITIAL_LAST_REV));
  insertMeta(connection, META_KEYS.writerEpoch, String(INITIAL_WRITER_EPOCH));
  insertMeta(connection, META_KEYS.createdAt, String(request.nowMs));
  connection.run("INSERT INTO project_runtime(id, state, paused, updated_rev) VALUES (1, 'DISCOVERY', 0, 0)");
  connection.run("INSERT INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES (?, ?, ?, ?, ?)", [
    request.supportedSchemaVersion,
    BOOTSTRAP_MIGRATION_NAME,
    BOOTSTRAP_MIGRATION_KIND,
    request.appVersion,
    request.nowMs
  ]);
}
function verifyFreshDatabase(connection, request) {
  const version = connection.pragmaInteger("user_version");
  if (version !== request.supportedSchemaVersion) {
    throw new DatabaseSchemaVersionError(version, request.supportedSchemaVersion);
  }
  const runtime = connection.get("SELECT id, state, paused, updated_rev FROM project_runtime WHERE id = 1");
  if (!runtime || Number(runtime.id) !== 1 || runtime.state !== "DISCOVERY" || Number(runtime.paused) !== 0) {
    throw new Error("state.db bootstrap did not seed the project_runtime singleton.");
  }
  for (const key of [
    META_KEYS.projectId,
    META_KEYS.streamEpoch,
    META_KEYS.lastRev,
    META_KEYS.writerEpoch,
    META_KEYS.createdAt
  ]) {
    const row = connection.get("SELECT value FROM meta WHERE key = ?", [key]);
    if (!row || row.value === null || row.value === void 0 || String(row.value).length === 0) {
      throw new Error(`state.db bootstrap did not seed meta.${key}.`);
    }
  }
  const migration = connection.get("SELECT version FROM schema_migrations WHERE version = ?", [
    request.supportedSchemaVersion
  ]);
  if (!migration)
    throw new Error("state.db bootstrap did not record schema_migrations version 1.");
  assertSchemaViews(connection);
}
function insertMeta(connection, key, value) {
  connection.run("INSERT INTO meta(key, value) VALUES (?, ?)", [key, value]);
}
function closeQuietly3(connection) {
  try {
    connection.close();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not open|already closed/i.test(message))
      return;
    throw error;
  }
}

// ../../packages/db/dist/state-db/process-identity.js
import { execFileSync } from "node:child_process";
import fs10 from "node:fs";
import os2 from "node:os";
import path7 from "node:path";
import { createHash, randomUUID } from "node:crypto";
var cachedIdentity;
var startTimeReaderForTests;
function currentProcessIdentity() {
  if (!cachedIdentity) {
    const startTime = queryStartTime(process.pid) ?? `local:${process.pid}:${randomUUID()}`;
    cachedIdentity = {
      pid: process.pid,
      processStartTime: startTime,
      hostname: os2.hostname()
    };
  }
  return cachedIdentity;
}
function classifyOwner(previous) {
  if (!previous)
    return { kind: "none" };
  const current = currentProcessIdentity();
  if (!Number.isInteger(previous.pid) || previous.pid <= 0) {
    return { kind: "dead", reason: "pid_dead" };
  }
  if (previous.pid === current.pid && previous.processStartTime === current.processStartTime) {
    return { kind: "self" };
  }
  if (!pidExists(previous.pid)) {
    return { kind: "dead", reason: "pid_dead" };
  }
  const observed = previous.pid === current.pid ? current.processStartTime : queryStartTime(previous.pid);
  if (observed === null) {
    return { kind: "live-other" };
  }
  if (observed === previous.processStartTime) {
    return previous.pid === current.pid ? { kind: "self" } : { kind: "live-other" };
  }
  return { kind: "reused", reason: "pid_reused" };
}
function pidExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode5(error) === "EPERM";
  }
}
function queryStartTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0)
    return null;
  if (cachedIdentity && pid === cachedIdentity.pid)
    return cachedIdentity.processStartTime;
  if (startTimeReaderForTests)
    return startTimeReaderForTests(pid);
  if (process.platform === "win32")
    return queryWindowsStartTime(pid);
  return queryPosixStartTime(pid);
}
var defaultWindowsCommandRunner = (file, args) => execFileSync(file, [...args], { encoding: "utf8", windowsHide: true, timeout: 15e3 });
var windowsCommandRunnerForTests;
function queryWindowsStartTime(pid) {
  return queryWindowsStartTimeWith(pid, windowsCommandRunnerForTests ?? defaultWindowsCommandRunner);
}
function queryWindowsStartTimeWith(pid, run) {
  try {
    const fromWmi = queryWmiStartTime(pid, run);
    if (fromWmi !== null)
      return fromWmi;
  } catch {
  }
  return queryPowerShellStartTime(pid, run);
}
var WMI_CREATION_DATE_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{3})\d{3}([+-]\d{3})$/;
function wmiCreationDateToEpochMs(value) {
  const match = WMI_CREATION_DATE_RE.exec(value.trim());
  if (!match)
    return null;
  const field = (index) => Number(match[index]);
  const wallClockAsUtc = Date.UTC(field(1), field(2) - 1, field(3), field(4), field(5), field(6)) + field(7);
  return String(wallClockAsUtc - field(8) * 6e4);
}
var WMI_PROBE_LINES = [
  "Set args = WScript.Arguments",
  'Set svc = GetObject("winmgmts:")',
  'Set procs = svc.ExecQuery("SELECT CreationDate FROM Win32_Process WHERE ProcessId = " & args(0))',
  "For Each p In procs",
  "  WScript.Echo p.CreationDate",
  "Next"
];
function wmiProbePath() {
  const body = WMI_PROBE_LINES.join("\r\n") + "\r\n";
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const probePath = path7.join(os2.tmpdir(), `ef-harness-wmi-creation-date-${digest}.vbs`);
  if (!fs10.existsSync(probePath))
    fs10.writeFileSync(probePath, body, "utf8");
  return probePath;
}
function wmiStartTimeFromOutput(stdout) {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0)
      continue;
    return wmiCreationDateToEpochMs(trimmed);
  }
  return null;
}
function powerShellStartTimeFromOutput(stdout) {
  const value = stdout.trim();
  return /^-?\d+$/.test(value) ? value : null;
}
function wmiArgs(pid) {
  return ["//NoLogo", wmiProbePath(), String(pid)];
}
function powerShellArgs(pid) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `try { $process = Get-Process -Id ${pid} -ErrorAction Stop; Write-Output ([DateTimeOffset]::new($process.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()) } catch { exit 3 }`
  ].join("; ");
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}
function queryWmiStartTime(pid, run) {
  return wmiStartTimeFromOutput(run("cscript.exe", wmiArgs(pid)));
}
function queryPowerShellStartTime(pid, run) {
  try {
    return powerShellStartTimeFromOutput(run("powershell.exe", powerShellArgs(pid)));
  } catch {
    return null;
  }
}
function queryPosixStartTime(pid) {
  const statPath = `/proc/${pid}/stat`;
  try {
    const stat = fs10.readFileSync(statPath, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0)
      return null;
    const fields = stat.slice(close + 2).split(" ");
    const startTicks = fields[19];
    return startTicks && /^\d+$/.test(startTicks) ? startTicks : null;
  } catch (error) {
    if (errorCode5(error) === "ENOENT")
      return null;
  }
  try {
    const stdout = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5e3
    });
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.length === 0)
      return null;
    return null;
  }
}
function errorCode5(error) {
  if (!error || typeof error !== "object" || !("code" in error))
    return void 0;
  const code = error.code;
  return typeof code === "string" ? code : void 0;
}

// ../../packages/db/dist/state-db/safe-mode.js
var SafeModeController = class {
  projectId;
  logger;
  active;
  status = null;
  listeners = /* @__PURE__ */ new Set();
  constructor(projectId, logger) {
    this.projectId = projectId;
    this.logger = logger;
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  isActive() {
    return this.active !== void 0;
  }
  statusPayload() {
    return this.status;
  }
  refuseIfActive() {
    if (!this.active)
      return;
    throw new ProjectSafeModeError(this.active.reason, this.active.diagnostics);
  }
  arm(reason, diagnostics) {
    const stored = {
      ...diagnostics,
      worktreesPreserved: true,
      checkpointsPreserved: true
    };
    this.active = { reason, diagnostics: stored };
    return stored;
  }
  publish(mode) {
    if (!this.active) {
      throw new Error("Safe mode cannot be published before it is armed.");
    }
    const payload = {
      priority: "high",
      projectId: this.projectId,
      mode,
      safeMode: true,
      reason: this.active.reason,
      diagnostics: this.active.diagnostics,
      dispatchBlocked: true,
      writesBlocked: true,
      worktreesPreserved: true,
      checkpointsPreserved: true
    };
    this.status = payload;
    this.logger.error("project entered safe mode", { event: "state_db.safe_mode", ...payload });
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch (error) {
        this.logger.warn("safe mode listener failed", {
          event: "state_db.safe_mode.listener_failed",
          message: errorMessage2(error)
        });
      }
    }
    return payload;
  }
};

// ../../packages/db/dist/state-db/self-heal.js
import fs11 from "node:fs";
var SIDECAR_SUFFIXES = ["", "-wal", "-shm", "-journal"];
function healStateDatabase(input2) {
  const { databasePath, logger } = input2;
  if (!fs11.existsSync(databasePath))
    return { status: "healthy" };
  if (madeByNewerApp(databasePath) || probeFile(databasePath))
    return { status: "healthy" };
  const stamp = new Date(input2.now).toISOString().replace(/[:.]/gu, "-");
  let keptCopy;
  try {
    keptCopy = keepDamagedCopy(databasePath, stamp);
  } catch (error) {
    logger.error("state.db self-heal could not preserve the damaged files; nothing was changed", {
      event: "state_db.heal.keep_failed",
      databasePath,
      message: errorText2(error)
    });
    return { status: "unrecoverable", keptCopy: null };
  }
  logger.warn("state.db failed its open probe; starting self-heal", {
    event: "state_db.heal.start",
    databasePath,
    keptCopy
  });
  attemptRepair(databasePath, (connection) => connection.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
  if (probeFile(databasePath)) {
    logger.warn("state.db repaired by WAL checkpoint", { event: "state_db.heal.repaired", step: "checkpoint", keptCopy });
    return { status: "repaired", step: "checkpoint", keptCopy };
  }
  attemptRepair(databasePath, (connection) => connection.exec("REINDEX"));
  if (probeFile(databasePath)) {
    logger.warn("state.db repaired by REINDEX", { event: "state_db.heal.repaired", step: "reindex", keptCopy });
    return { status: "repaired", step: "reindex", keptCopy };
  }
  for (const backup of newestFirst(listBackups(input2.backupDirectory))) {
    if (madeByNewerApp(backup) || !probeFile(backup)) {
      logger.warn("state.db backup failed quick_check; trying an older one", {
        event: "state_db.heal.backup_rejected",
        backup
      });
      continue;
    }
    try {
      removeLiveFiles(databasePath);
      fs11.copyFileSync(backup, databasePath);
    } catch (error) {
      logger.error("state.db restore from backup failed", {
        event: "state_db.heal.restore_failed",
        backup,
        message: errorText2(error)
      });
      return { status: "unrecoverable", keptCopy };
    }
    if (probeFile(databasePath)) {
      logger.warn("state.db restored from the newest good backup; writes since that backup are not in it", {
        event: "state_db.heal.restored",
        backup,
        keptCopy
      });
      return { status: "restored", backup, keptCopy };
    }
  }
  logger.error("state.db could not be repaired from checkpoint, REINDEX or any backup", {
    event: "state_db.heal.unrecoverable",
    databasePath,
    keptCopy
  });
  return { status: "unrecoverable", keptCopy };
}
function madeByNewerApp(file) {
  try {
    return probeUserVersion(file) > APP_SUPPORTED_SCHEMA_VERSION;
  } catch {
    return false;
  }
}
function probeFile(file) {
  let connection;
  try {
    connection = openStateConnection(file, "readonly");
    return integrityReportOk(readIntegrityReport(connection, "integrity_check"));
  } catch {
    return false;
  } finally {
    connection?.close();
  }
}
function attemptRepair(file, run) {
  let connection;
  try {
    connection = openStateConnection(file, "readwrite");
    run(connection);
  } catch {
  } finally {
    connection?.close();
  }
}
function keepDamagedCopy(databasePath, stamp) {
  const kept = `${databasePath}.corrupt-${stamp}`;
  for (const suffix of SIDECAR_SUFFIXES) {
    const source = `${databasePath}${suffix}`;
    if (fs11.existsSync(source))
      fs11.copyFileSync(source, `${kept}${suffix}`);
  }
  return kept;
}
function removeLiveFiles(databasePath) {
  for (const suffix of SIDECAR_SUFFIXES) {
    fs11.rmSync(`${databasePath}${suffix}`, { force: true });
  }
}
function listBackups(backupDirectory) {
  return [...listPreMigrationBackups(backupDirectory), ...listDailyBackups(backupDirectory, "state")];
}
function newestFirst(files) {
  return [...files].sort((left, right) => {
    const delta = fs11.statSync(right).mtimeMs - fs11.statSync(left).mtimeMs;
    return delta !== 0 ? delta : right.localeCompare(left);
  });
}
function errorText2(error) {
  return error instanceof Error ? error.message : String(error);
}

// ../../packages/db/dist/state-db/project-state-db.js
var openProjects = /* @__PURE__ */ new Map();
function openProjectStateDb(options) {
  const paths = resolveProjectPaths(options.projectId, options.rootDir);
  const existing = openProjects.get(options.projectId);
  if (existing && !existing.isClosed())
    return existing;
  const db = new ProjectStateDb(options, paths);
  openProjects.set(options.projectId, db);
  try {
    db.open();
    return db;
  } catch (error) {
    if (openProjects.get(options.projectId) === db)
      openProjects.delete(options.projectId);
    db.abandon();
    throw error;
  }
}
var ProjectStateDb = class {
  projectId;
  paths;
  logger;
  clock;
  appVersion;
  supportedSchemaVersion;
  beforePublish;
  safeMode;
  resyncListeners = /* @__PURE__ */ new Set();
  session;
  readersPool;
  lock;
  modeValue;
  closed = false;
  cachedDataVersion;
  userVersionValue = 0;
  lastQuickCheck = null;
  constructor(options, paths) {
    this.projectId = options.projectId;
    this.paths = paths;
    this.logger = options.logger ?? createDefaultLogger();
    this.clock = options.now ?? (() => Date.now());
    this.appVersion = options.appVersion ?? DEFAULT_APP_VERSION;
    this.supportedSchemaVersion = options.supportedSchemaVersion ?? APP_SUPPORTED_SCHEMA_VERSION;
    this.beforePublish = options.beforePublish;
    this.safeMode = new SafeModeController(this.projectId, this.logger);
    if (options.onSafeMode)
      this.safeMode.subscribe(options.onSafeMode);
    if (options.onResyncRequired)
      this.resyncListeners.add(options.onResyncRequired);
  }
  get databasePath() {
    return this.paths.databasePath;
  }
  get backupDirectory() {
    return this.paths.backupDirectory;
  }
  get mode() {
    this.assertOpen();
    return this.modeValue ?? "readonly";
  }
  get writer() {
    return this.connection().driver;
  }
  get readers() {
    this.assertOpen();
    if (this.readersPool === void 0) {
      this.readersPool = new WorkerReaderPool({
        location: this.paths.databasePath,
        role: "state",
        size: 2,
        lazy: true
      });
    }
    return this.readersPool;
  }
  query(name) {
    this.assertOpen();
    return lookupNamedQuery(name);
  }
  isClosed() {
    return this.closed;
  }
  open() {
    ensureProjectDirectories(this.paths);
    const lock = ExclusiveWriterLock.tryAcquire(this.paths.lockPath);
    if (lock === "busy") {
      this.openReadonly("exclusive writer lock is held");
      return;
    }
    this.lock = lock;
    try {
      discardSqliteFile(this.paths.initTempPath);
      if (!fs12.existsSync(this.paths.databasePath)) {
        this.publishNewDatabase();
      } else {
        healStateDatabase({
          databasePath: this.paths.databasePath,
          backupDirectory: this.paths.backupDirectory,
          logger: this.logger,
          now: this.clock()
        });
      }
      this.migrateForward();
      this.modeValue = "readwrite";
      this.session = openStateConnection(this.paths.databasePath, "readwrite");
      this.reconcileOwner();
      this.refreshCachedDataVersion();
      this.runStartupChecks();
    } catch (error) {
      this.recoverOpenFailure(error);
    }
  }
  close() {
    if (this.closed)
      return;
    this.releaseResources(true);
    this.unregister();
  }
  abandon() {
    this.releaseResources(false);
    this.unregister();
  }
  getMeta(key) {
    assertMetaKey(key);
    this.assertOpen();
    return this.readMeta(key);
  }
  setMeta(key, value) {
    assertMetaKey(key);
    this.writeMeta(key, value);
  }
  getOwner() {
    this.assertOpen();
    return this.readOwner();
  }
  acquireWriterLock() {
    this.assertOpen();
    return {
      acquired: this.modeValue === "readwrite" && this.lock !== void 0,
      mode: this.mode,
      owner: this.readOwner()
    };
  }
  /**
   * A same-process connection just committed to this file. Refresh the cached
   * `data_version` so the next check does not treat that commit as a foreign writer.
   */
  adoptDataVersion() {
    this.assertOpen();
    if (this.safeMode.isActive())
      return;
    this.refreshCachedDataVersion();
  }
  checkDataVersion() {
    this.assertOpen();
    this.safeMode.refuseIfActive();
    const current = this.connection().pragmaInteger("data_version");
    const previous = this.cachedDataVersion;
    if (previous === void 0 || current === previous) {
      this.cachedDataVersion = current;
      return { dataVersion: current, foreignWrite: false };
    }
    const quickCheck = readIntegrityReport(this.connection(), "quick_check");
    this.lastQuickCheck = quickCheck;
    const reason = integrityReportOk(quickCheck) ? "foreign_write" : "corrupt";
    const diagnostics = this.diagnostics(`Another connection committed to state.db (PRAGMA data_version ${previous} -> ${current}).`, { quickCheck, dataVersion: current, previousDataVersion: previous });
    this.enterSafeMode(reason, diagnostics);
    throw new ProjectSafeModeError(reason, diagnostics);
  }
  enterSafeMode(reason, diagnostics) {
    this.assertOpen();
    const stored = this.safeMode.arm(reason, diagnostics);
    this.persistSafeMode(reason, stored);
    this.safeMode.publish(this.modeValue ?? "readonly");
  }
  isSafeMode() {
    this.assertOpen();
    return this.safeMode.isActive();
  }
  getSafeModeStatus() {
    this.assertOpen();
    return this.safeMode.statusPayload();
  }
  getLastQuickCheck() {
    this.assertOpen();
    return this.lastQuickCheck;
  }
  assertCanDispatch() {
    this.assertMutable();
  }
  onSafeMode(listener) {
    return this.safeMode.subscribe(listener);
  }
  getStreamEpoch() {
    this.assertOpen();
    return requireSafeInteger(this.readMeta(META_KEYS.streamEpoch), "stream_epoch");
  }
  bumpStreamEpoch(reason) {
    this.assertMutable();
    this.checkDataVersion();
    let next = INITIAL_STREAM_EPOCH;
    try {
      this.connection().immediate(() => {
        next = requireSafeInteger(this.readMeta(META_KEYS.streamEpoch), "stream_epoch") + 1;
        this.upsert(META_KEYS.streamEpoch, String(next));
      });
    } catch (error) {
      this.handleWriteError(error);
    }
    this.refreshCachedDataVersion();
    const payload = {
      type: "resync_required",
      projectId: this.projectId,
      streamEpoch: next,
      reason
    };
    this.logger.info("bumped stream_epoch", { event: "state_db.stream_epoch", ...payload });
    for (const listener of this.resyncListeners) {
      try {
        listener(payload);
      } catch (error) {
        this.logger.warn("resync listener failed", {
          event: "state_db.stream_epoch.listener_failed",
          message: errorMessage2(error)
        });
      }
    }
    return payload;
  }
  onResyncRequired(listener) {
    this.resyncListeners.add(listener);
    return () => {
      this.resyncListeners.delete(listener);
    };
  }
  isIntegrityCheckDue(nowMs) {
    this.assertOpen();
    const now = nowMs ?? this.now();
    const raw = this.readMeta(META_KEYS.lastIntegrityCheckAt);
    if (raw === null)
      return true;
    const last = Number(raw);
    if (!Number.isSafeInteger(last))
      return true;
    return now - last >= WEEK_MS;
  }
  runIntegrityCheckIfDue(nowMs) {
    this.assertOpen();
    if (this.modeValue !== "readwrite")
      throw new ReadOnlyDatabaseError();
    const now = nowMs ?? this.now();
    if (!this.isIntegrityCheckDue(now))
      return { ran: false, ok: true, report: "" };
    let report;
    try {
      report = readIntegrityReport(this.connection(), "integrity_check");
    } catch (error) {
      this.handleWriteError(error);
    }
    const ok = integrityReportOk(report);
    if (!ok) {
      const entering = !this.safeMode.isActive();
      const diagnostics = this.diagnostics(`PRAGMA integrity_check failed: ${report}`, { quickCheck: report });
      this.enterSafeMode("corrupt", diagnostics);
      if (entering)
        throw new ProjectSafeModeError("corrupt", diagnostics);
      return { ran: true, ok: false, report };
    }
    if (!this.safeMode.isActive())
      this.writeMeta(META_KEYS.lastIntegrityCheckAt, String(now));
    this.logger.info("finished weekly integrity_check", {
      event: "state_db.integrity_check",
      projectId: this.projectId,
      ok: true
    });
    return { ran: true, ok: true, report };
  }
  getUserVersion() {
    this.assertOpen();
    return this.userVersionValue;
  }
  getProjectRuntime() {
    this.assertOpen();
    const row = this.connection().get("SELECT id, state, paused, updated_rev FROM project_runtime WHERE id = 1");
    if (!row)
      throw new Error("project_runtime singleton is missing.");
    const id = asSafeInteger(row.id, "project_runtime.id");
    if (id !== 1)
      throw new Error("project_runtime.id must be 1.");
    return {
      id: 1,
      state: String(row.state),
      paused: asSafeInteger(row.paused, "project_runtime.paused"),
      updatedRev: asSafeInteger(row.updated_rev, "project_runtime.updated_rev")
    };
  }
  listSchemaMigrations() {
    this.assertOpen();
    return this.connection().all("SELECT version, name, kind, app_version, applied_at FROM schema_migrations ORDER BY version").map((row) => ({
      version: asSafeInteger(row.version, "schema_migrations.version"),
      name: String(row.name),
      kind: String(row.kind),
      appVersion: String(row.app_version),
      appliedAt: asSafeInteger(row.applied_at, "schema_migrations.applied_at")
    }));
  }
  evaluateSearchText(value) {
    this.assertOpen();
    const row = this.connection().get("SELECT ef_search_text(?) AS text", [value]);
    const text2 = row?.text;
    return text2 === void 0 || text2 === null ? "" : String(text2);
  }
  /** Caps allocated pages so the next large write raises SQLITE_FULL without filling the disk. */
  applyStorageCeiling(maxPageCount) {
    this.assertWriter();
    this.safeMode.refuseIfActive();
    if (!Number.isSafeInteger(maxPageCount) || maxPageCount < 1) {
      throw new Error("Storage ceiling must be a positive safe integer page count.");
    }
    this.connection().exec(`PRAGMA max_page_count = ${maxPageCount}`);
  }
  getPageCount() {
    this.assertOpen();
    return this.connection().pragmaInteger("page_count");
  }
  publishNewDatabase() {
    const request = {
      databasePath: this.paths.databasePath,
      tempPath: this.paths.initTempPath,
      projectId: this.projectId,
      nowMs: this.now(),
      appVersion: this.appVersion,
      supportedSchemaVersion: PRODUCTION_SCHEMA_VERSION,
      ...this.beforePublish ? { beforePublish: this.beforePublish } : {}
    };
    bootstrapStateDatabase(request);
    this.logger.info("initialized state.db", {
      event: "state_db.bootstrap",
      projectId: this.projectId,
      path: this.paths.databasePath
    });
  }
  openReadonly(message) {
    try {
      this.waitForPublishedDatabase();
      this.assertOpenedVersion();
      this.modeValue = "readonly";
      this.session = openStateConnection(this.paths.databasePath, "readonly");
      this.logger.info("opened state.db read-only", {
        event: "state_db.readonly_fallback",
        projectId: this.projectId,
        message
      });
      this.refreshCachedDataVersion();
      this.runStartupChecks();
    } catch (error) {
      this.recoverOpenFailure(error);
    }
  }
  recoverOpenFailure(error) {
    if (error instanceof ProjectSafeModeError || error instanceof DatabaseVersionTooNewError || error instanceof DatabaseSchemaVersionError) {
      this.abandon();
      throw error;
    }
    const failure = classifyWriteFailure(error);
    if (failure === "other") {
      this.abandon();
      throw error instanceof Error ? error : new Error(errorMessage2(error));
    }
    const reason = failure === "disk" ? "disk_io_error" : "corrupt";
    const code = sqliteErrorCode(error);
    const diagnostics = this.diagnostics(errorMessage2(error), {
      ...code === void 0 ? {} : { sqliteCode: code }
    });
    if (!this.session || this.closed) {
      this.abandon();
      throw new ProjectSafeModeError(reason, diagnostics);
    }
    try {
      this.enterSafeMode(reason, diagnostics);
    } catch (enterError) {
      this.abandon();
      if (enterError instanceof ProjectSafeModeError)
        throw enterError;
      throw new ProjectSafeModeError(reason, diagnostics);
    }
  }
  readUserVersionOrThrow() {
    try {
      return probeUserVersion(this.paths.databasePath);
    } catch (error) {
      if (classifyWriteFailure(error) !== "corrupt")
        throw error;
      const code = sqliteErrorCode(error);
      throw new ProjectSafeModeError("corrupt", this.diagnostics(`state.db could not be opened: ${errorMessage2(error)}`, {
        ...code === void 0 ? {} : { sqliteCode: code }
      }));
    }
  }
  /** Read-only opens must already be at the migrated version. */
  assertOpenedVersion() {
    const version = this.readUserVersionOrThrow();
    this.userVersionValue = version;
    if (version > this.supportedSchemaVersion) {
      throw new DatabaseVersionTooNewError(version, this.supportedSchemaVersion, this.paths.backupDirectory);
    }
    if (version !== this.supportedSchemaVersion) {
      throw new DatabaseSchemaVersionError(version, this.supportedSchemaVersion);
    }
  }
  /** Writer opens run forward migrations until `user_version` matches this binary. */
  migrateForward() {
    const version = this.readUserVersionOrThrow();
    if (version > this.supportedSchemaVersion) {
      throw new DatabaseVersionTooNewError(version, this.supportedSchemaVersion, this.paths.backupDirectory);
    }
    if (version < PRODUCTION_SCHEMA_VERSION) {
      throw new DatabaseSchemaVersionError(version, this.supportedSchemaVersion);
    }
    if (version === this.supportedSchemaVersion) {
      this.userVersionValue = version;
      return;
    }
    try {
      const outcome = upgradeDatabaseOnOpen({
        dbPath: this.paths.databasePath,
        targetDb: "state",
        appVersion: this.appVersion,
        backupsDir: this.paths.backupDirectory,
        projectId: this.projectId,
        globalDbPath: path8.join(this.paths.rootDir, "global.db"),
        clock: { now: () => this.now() }
      });
      this.userVersionValue = outcome.toVersion;
    } catch (error) {
      if (error instanceof DatabaseNewerThanAppError) {
        throw new DatabaseVersionTooNewError(error.userVersion, error.maxKnownVersion, this.paths.backupDirectory);
      }
      throw error;
    }
    if (this.userVersionValue !== this.supportedSchemaVersion) {
      throw new DatabaseSchemaVersionError(this.userVersionValue, this.supportedSchemaVersion);
    }
  }
  reconcileOwner() {
    const raw = this.readMeta(META_KEYS.owner);
    const previous = raw === null ? null : parseOwner(raw);
    if (raw !== null && previous === null) {
      this.takeOwnership(null, "pid_dead", this.readWriterEpoch() + 1);
      return;
    }
    const classification = classifyOwner(previous);
    if (classification.kind === "live-other") {
      this.becomeReadonly("owner row belongs to a live process");
      return;
    }
    if (classification.kind === "none") {
      this.takeOwnership(null, void 0, INITIAL_WRITER_EPOCH);
      return;
    }
    if (classification.kind === "self" && previous) {
      this.takeOwnership(previous, void 0, previous.epoch);
      return;
    }
    const priorEpoch = previous?.epoch ?? this.readWriterEpoch();
    const reason = classification.kind === "reused" ? "pid_reused" : "pid_dead";
    this.takeOwnership(previous, reason, priorEpoch + 1);
  }
  takeOwnership(previous, stale, epoch) {
    const identity = currentProcessIdentity();
    const owner = {
      pid: identity.pid,
      processStartTime: identity.processStartTime,
      epoch,
      hostname: identity.hostname,
      acquiredAt: this.now()
    };
    try {
      this.connection().immediate(() => {
        this.upsert(META_KEYS.owner, JSON.stringify(owner));
        this.upsert(META_KEYS.writerEpoch, String(epoch));
      });
    } catch (error) {
      this.handleWriteError(error);
    }
    if (stale) {
      this.logger.warn("reclaimed stale state.db writer lock", {
        event: "state_db.writer_lock.reclaimed",
        projectId: this.projectId,
        reason: stale,
        previousOwner: previous,
        owner
      });
    }
  }
  becomeReadonly(message) {
    const session = this.session;
    this.session = void 0;
    if (session)
      session.close();
    this.lock?.release();
    this.lock = void 0;
    this.modeValue = "readonly";
    this.session = openStateConnection(this.paths.databasePath, "readonly");
    this.logger.warn("opened state.db read-only", {
      event: "state_db.readonly_fallback",
      projectId: this.projectId,
      message
    });
  }
  runStartupChecks() {
    let report;
    try {
      report = readIntegrityReport(this.connection(), "quick_check");
    } catch (error) {
      const failure = classifyWriteFailure(error);
      if (failure === "other")
        throw error;
      const reason = failure === "disk" ? "disk_io_error" : "corrupt";
      const code = sqliteErrorCode(error);
      this.enterSafeMode(reason, this.diagnostics(errorMessage2(error), {
        ...code === void 0 ? {} : { sqliteCode: code }
      }));
      return;
    }
    this.lastQuickCheck = report;
    if (!integrityReportOk(report)) {
      this.enterSafeMode("corrupt", this.diagnostics(`PRAGMA quick_check failed: ${report}`, { quickCheck: report }));
    }
    this.restorePersistedSafeMode();
  }
  restorePersistedSafeMode() {
    if (this.safeMode.isActive())
      return;
    if (this.readMeta(META_KEYS.safeMode) !== "1")
      return;
    const reason = parseReason(this.readMeta(META_KEYS.safeModeReason));
    const diagnostics = parseDiagnostics(this.readMeta(META_KEYS.safeModeDiagnostics)) ?? this.diagnostics("Project was already in safe mode.");
    this.enterSafeMode(reason, diagnostics);
  }
  persistSafeMode(reason, diagnostics) {
    if (this.modeValue !== "readwrite" || !this.session)
      return;
    try {
      this.session.immediate(() => {
        this.upsert(META_KEYS.safeMode, "1");
        this.upsert(META_KEYS.safeModeReason, reason);
        this.upsert(META_KEYS.safeModeDiagnostics, JSON.stringify(diagnostics));
      });
      this.refreshCachedDataVersion();
    } catch (error) {
      this.logger.error("safe mode flag could not be persisted", {
        event: "state_db.safe_mode.persist_failed",
        message: errorMessage2(error)
      });
    }
  }
  writeMeta(key, value) {
    this.assertMutable();
    this.checkDataVersion();
    try {
      this.connection().immediate(() => {
        this.upsert(key, value);
      });
    } catch (error) {
      this.handleWriteError(error);
    }
    this.refreshCachedDataVersion();
  }
  handleWriteError(error) {
    const failure = classifyWriteFailure(error);
    if (failure === "other") {
      throw error instanceof Error ? error : new Error(errorMessage2(error));
    }
    const reason = failure === "disk" ? "disk_io_error" : "corrupt";
    const code = sqliteErrorCode(error);
    const diagnostics = this.diagnostics(errorMessage2(error), {
      ...code === void 0 ? {} : { sqliteCode: code }
    });
    this.enterSafeMode(reason, diagnostics);
    throw new ProjectSafeModeError(reason, diagnostics);
  }
  upsert(key, value) {
    this.connection().run("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
  }
  readMeta(key) {
    const row = this.connection().get("SELECT value FROM meta WHERE key = ?", [key]);
    if (!row || row.value === void 0 || row.value === null)
      return null;
    return String(row.value);
  }
  readOwner() {
    const raw = this.readMeta(META_KEYS.owner);
    if (raw === null)
      return null;
    return parseOwner(raw);
  }
  readWriterEpoch() {
    const raw = this.readMeta(META_KEYS.writerEpoch);
    if (raw === null)
      return INITIAL_WRITER_EPOCH;
    return requireSafeInteger(raw, "writer_epoch");
  }
  refreshCachedDataVersion() {
    this.cachedDataVersion = this.connection().pragmaInteger("data_version");
  }
  waitForPublishedDatabase() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (fs12.existsSync(this.paths.databasePath))
        return;
      sleepMs(50);
    }
    throw new Error(`state.db is not available at ${this.paths.databasePath}.`);
  }
  releaseResources(checkpoint) {
    if (this.closed)
      return;
    this.closed = true;
    const readers = this.readersPool;
    this.readersPool = void 0;
    if (readers) {
      void readers.close();
    }
    const session = this.session;
    this.session = void 0;
    if (session) {
      try {
        session.close(checkpoint && session.mode === "readwrite" ? void 0 : { skipCheckpoint: true });
      } catch (error) {
        const message = errorMessage2(error);
        if (!/not open|already closed/i.test(message)) {
          this.logger.warn("state.db close failed", { event: "state_db.close_failed", message });
        }
      }
    }
    this.lock?.release();
    this.lock = void 0;
  }
  unregister() {
    if (openProjects.get(this.projectId) === this)
      openProjects.delete(this.projectId);
  }
  connection() {
    if (this.closed || !this.session)
      throw new ClosedDatabaseError();
    return this.session;
  }
  assertOpen() {
    if (this.closed || !this.session)
      throw new ClosedDatabaseError();
  }
  assertWriter() {
    this.assertOpen();
    if (this.modeValue !== "readwrite")
      throw new ReadOnlyDatabaseError();
  }
  assertMutable() {
    this.assertWriter();
    this.safeMode.refuseIfActive();
  }
  now() {
    const value = this.clock();
    if (!Number.isSafeInteger(value)) {
      throw new Error("Clock did not return a safe integer millisecond timestamp.");
    }
    return value;
  }
  diagnostics(message, extra) {
    const diagnostics = {
      message,
      worktreesPreserved: true,
      checkpointsPreserved: true
    };
    if (extra?.quickCheck !== void 0)
      diagnostics.quickCheck = extra.quickCheck;
    if (extra?.sqliteCode !== void 0)
      diagnostics.sqliteCode = extra.sqliteCode;
    if (extra?.dataVersion !== void 0)
      diagnostics.dataVersion = extra.dataVersion;
    if (extra?.previousDataVersion !== void 0) {
      diagnostics.previousDataVersion = extra.previousDataVersion;
    }
    return diagnostics;
  }
};
function assertMetaKey(key) {
  if (key.length === 0 || key.length > 200 || key.includes("\0")) {
    throw new Error("meta key must be a non-empty string of at most 200 characters.");
  }
}
function requireSafeInteger(value, label) {
  if (value === null)
    throw new Error(`${label} is missing from meta.`);
  return asSafeInteger(value, label);
}
function parseOwner(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object")
      return null;
    const record = value;
    const { pid, processStartTime: processStartTime2, epoch, hostname, acquiredAt } = record;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid))
      return null;
    if (typeof processStartTime2 !== "string" || processStartTime2.length === 0)
      return null;
    if (typeof epoch !== "number" || !Number.isSafeInteger(epoch))
      return null;
    if (typeof hostname !== "string")
      return null;
    if (typeof acquiredAt !== "number" || !Number.isSafeInteger(acquiredAt))
      return null;
    return { pid, processStartTime: processStartTime2, epoch, hostname, acquiredAt };
  } catch (error) {
    const message = errorMessage2(error);
    if (message.length === 0)
      return null;
    return null;
  }
}
function parseReason(value) {
  if (value === "foreign_write" || value === "disk_io_error" || value === "corrupt")
    return value;
  return "corrupt";
}
function parseDiagnostics(raw) {
  if (raw === null)
    return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object")
      return null;
    const record = value;
    if (typeof record.message !== "string")
      return null;
    const diagnostics = {
      message: record.message,
      worktreesPreserved: true,
      checkpointsPreserved: true
    };
    if (typeof record.quickCheck === "string")
      diagnostics.quickCheck = record.quickCheck;
    if (typeof record.sqliteCode === "number")
      diagnostics.sqliteCode = record.sqliteCode;
    if (typeof record.dataVersion === "number")
      diagnostics.dataVersion = record.dataVersion;
    if (typeof record.previousDataVersion === "number") {
      diagnostics.previousDataVersion = record.previousDataVersion;
    }
    return diagnostics;
  } catch (error) {
    const message = errorMessage2(error);
    if (message.length === 0)
      return null;
    return null;
  }
}

// ../../packages/db/dist/auxiliary-dbs/broker-lock.js
import { DatabaseSync as DatabaseSync4 } from "node:sqlite";

// ../../packages/db/dist/auxiliary-dbs/global-broker-db.js
import { DatabaseSync as DatabaseSync5 } from "node:sqlite";

// ../../packages/db/dist/auxiliary-dbs/process-identity.js
var processStartTime = Date.now() - Math.round(process.uptime() * 1e3);

// ../../packages/db/dist/auxiliary-dbs/global-broker-db.js
var RESEARCH_CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/auxiliary-dbs/telemetry-db.js
var TELEMETRY_RETENTION_MS = 14 * 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/recovery/sqlite-io.js
import { DatabaseSync as DatabaseSync6 } from "node:sqlite";

// ../../packages/db/dist/knowledge/errors.js
var KnowledgeGraphError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
};
var StaleReadSetError = class extends KnowledgeGraphError {
  entries;
  constructor(entries) {
    const detail = entries.map((entry) => {
      const where = "dir" in entry ? ` ${entry.dir} ${entry.edgeType}` : "";
      return `${entry.target}${where} read ${String(entry.readVersion)} current ${String(entry.currentVersion)}`;
    }).join("; ");
    super("stale_read_set", `stale read set: ${detail}`);
    this.entries = entries;
  }
};
var KnowledgeBarrierError = class extends KnowledgeGraphError {
  constructor(message = "commitChangeSet runs alone inside BEGIN IMMEDIATE and cannot join a group-commit batch") {
    super("knowledge_barrier", message);
  }
};
var InvalidBasisError = class extends KnowledgeGraphError {
  constructor(message) {
    super("invalid_basis", message);
  }
};
var InvalidProposalError = class extends KnowledgeGraphError {
  constructor(message) {
    super("invalid_proposal", message);
  }
};
var EntityIdError2 = class extends KnowledgeGraphError {
  constructor(message) {
    super("invalid_entity_id", message);
  }
};
var CanonicalizationError2 = class extends KnowledgeGraphError {
  constructor(code, message) {
    super(code, message);
  }
};
var NodeVersionGuardError = class extends KnowledgeGraphError {
  constructor(message) {
    super("node_version_guard", message);
  }
};
var NodeDeletionForbiddenError = class extends KnowledgeGraphError {
  constructor(message) {
    super("nodes_no_delete", message);
  }
};
var DanglingReferenceError = class extends KnowledgeGraphError {
  constructor(message) {
    super("dangling_reference", message);
  }
};
var DuplicateNodeIdError = class extends KnowledgeGraphError {
  constructor(message) {
    super("duplicate_node_id", message);
  }
};
var DuplicateCurrentEdgeError = class extends KnowledgeGraphError {
  constructor(message) {
    super("duplicate_current_edge", message);
  }
};
var DuplicateLogicalNameError = class extends KnowledgeGraphError {
  constructor(message) {
    super("duplicate_logical_name", message);
  }
};
var EdgeNotCurrentError = class extends KnowledgeGraphError {
  constructor(message) {
    super("edge_not_current", message);
  }
};
var EdgeIntervalError = class extends KnowledgeGraphError {
  constructor(message) {
    super("edge_interval", message);
  }
};
var UnknownNodeError = class extends KnowledgeGraphError {
  constructor(id) {
    super("unknown_node", `unknown node ${id}`);
  }
};
var UnknownNodeVersionError = class extends KnowledgeGraphError {
  constructor(id, version) {
    super("unknown_node_version", `node ${id} has no version ${String(version)}`);
  }
};
var QueryCatalogError = class extends KnowledgeGraphError {
  constructor(message) {
    super("query_catalog", message);
  }
};
var InvalidCursorError = class extends KnowledgeGraphError {
  constructor(message) {
    super("invalid_cursor", message);
  }
};
var HistoryDriftError = class extends KnowledgeGraphError {
  constructor(message) {
    super("history_drift", message);
  }
};

// ../../packages/db/dist/knowledge/query-catalog.js
function loadQueryCatalog2(connection, queriesSql) {
  const queries = parseQueryCatalog2(queriesSql);
  const prepared = /* @__PURE__ */ new Map();
  function requireQuery(name) {
    const query = queries.get(name);
    if (!query)
      throw new QueryCatalogError(`unknown query: ${name}`);
    return query;
  }
  function statement(name, params) {
    const query = requireQuery(name);
    const keys = Object.keys(params);
    const missing = query.params.filter((param) => !Object.prototype.hasOwnProperty.call(params, param));
    const extra = keys.filter((key) => !query.params.includes(key));
    if (missing.length > 0 || extra.length > 0) {
      throw new QueryCatalogError(`query ${name} parameter mismatch; missing [${missing.join(", ")}] extra [${extra.join(", ")}]`);
    }
    const cached = prepared.get(name);
    if (cached)
      return cached;
    const compiled = connection.prepare(query.sql);
    prepared.set(name, compiled);
    return compiled;
  }
  return {
    sql(name) {
      return requireQuery(name).sql;
    },
    all(name, params = {}) {
      return statement(name, params).all(params);
    },
    get(name, params = {}) {
      return statement(name, params).get(params);
    },
    run(name, params = {}) {
      return statement(name, params).run(params);
    }
  };
}
function parseQueryCatalog2(queriesSql) {
  const queries = /* @__PURE__ */ new Map();
  for (const query of parseQueryCatalog(queriesSql)) {
    if (query.sql.length === 0)
      continue;
    queries.set(query.name, { sql: query.sql, params: query.params });
  }
  return queries;
}

// ../../packages/db/dist/knowledge/canonical.js
import { createHash as createHash2 } from "node:crypto";
var CONTENT_HASH_PREFIX2 = "sha256:";
var ENTITY_ID_SPECS2 = Object.freeze([
  { prefix: "T", minWidth: 2 },
  { prefix: "R", minWidth: 2 },
  { prefix: "SI-", minWidth: 3 },
  { prefix: "EC-", minWidth: 3 },
  { prefix: "C-", minWidth: 3 },
  { prefix: "AC-", minWidth: 2 },
  { prefix: "A", minWidth: 4 },
  { prefix: "F", minWidth: 2 },
  { prefix: "D-", minWidth: 4 },
  { prefix: "CS-", minWidth: 2 },
  { prefix: "EV-", minWidth: 5 },
  { prefix: "CCR-", minWidth: 2 },
  { prefix: "VR-", minWidth: 4 },
  { prefix: "RS-", minWidth: 1 },
  { prefix: "SRC-", minWidth: 2 },
  { prefix: "W", minWidth: 1 },
  { prefix: "S-", minWidth: 1 }
]);
function formatEntityId2(prefix, sequence) {
  const spec = ENTITY_ID_SPECS2.find((item) => item.prefix === prefix);
  if (!spec)
    throw new EntityIdError2(`unknown entity id prefix: ${prefix}`);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new EntityIdError2("entity id sequence must be an integer greater than or equal to 1");
  }
  return spec.prefix + String(sequence).padStart(spec.minWidth, "0");
}
function normalizeNfc2(value) {
  return normalizeValue(value, /* @__PURE__ */ new Set());
}
function computeNodeContentHash2(node) {
  if (typeof node.kind !== "string" || typeof node.title !== "string" || typeof node.text !== "string") {
    throw new CanonicalizationError2("invalid_input", "kind, title, and text must be strings");
  }
  const payload = {
    kind: node.kind,
    title: node.title,
    text: node.text,
    fields: node.fields === void 0 ? {} : node.fields
  };
  return digestSha2562(canonicalizeJson2(normalizeNfc2(payload)));
}
function digestSha2562(text2) {
  return `${CONTENT_HASH_PREFIX2}${createHash2("sha256").update(text2, "utf8").digest("hex")}`;
}
function normalizeValue(value, stack) {
  if (typeof value === "string")
    return value.normalize("NFC");
  if (value === null || typeof value !== "object")
    return value;
  if (stack.has(value)) {
    throw new CanonicalizationError2("circular", "circular reference in NFC normalization");
  }
  assertSupportedContainer2(value);
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      const copy2 = new Array(value.length);
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index))
          continue;
        copy2[index] = normalizeValue(value[index], stack);
      }
      return copy2;
    }
    const copy = /* @__PURE__ */ Object.create(null);
    const seen = /* @__PURE__ */ new Set();
    for (const key of Object.keys(value)) {
      const own = readOwnData2(value, key);
      if (!own.ok)
        continue;
      const normalizedKey = key.normalize("NFC");
      if (seen.has(normalizedKey)) {
        throw new CanonicalizationError2("nfc_key_collision", "two object keys normalize to the same NFC string");
      }
      seen.add(normalizedKey);
      Object.defineProperty(copy, normalizedKey, {
        value: normalizeValue(own.value, stack),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return copy;
  } finally {
    stack.delete(value);
  }
}
function canonicalizeJson2(value) {
  const parts = [];
  serialize(value, /* @__PURE__ */ new Set(), parts);
  return parts.join("");
}
function serialize(value, stack, parts) {
  if (value === null) {
    parts.push("null");
    return;
  }
  switch (typeof value) {
    case "boolean":
      parts.push(value ? "true" : "false");
      return;
    case "string":
      parts.push(encodeJsonString(value));
      return;
    case "number":
      parts.push(encodeNumber(value));
      return;
    case "bigint":
      throw new CanonicalizationError2("bigint", "BigInt is not canonical JSON");
    case "undefined":
    case "function":
    case "symbol":
      throw new CanonicalizationError2("unsupported_type", `${typeof value} has no canonical JSON representation`);
    case "object":
      break;
    default:
      throw new CanonicalizationError2("unsupported_type", "unsupported JSON value");
  }
  if (stack.has(value)) {
    throw new CanonicalizationError2("circular", "circular reference in canonical JSON");
  }
  assertSupportedContainer2(value);
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      parts.push("[");
      for (let index = 0; index < value.length; index += 1) {
        if (index > 0)
          parts.push(",");
        const own = Object.prototype.hasOwnProperty.call(value, index);
        const hole = !own || value[index] === void 0 || typeof value[index] === "function" || typeof value[index] === "symbol";
        if (hole)
          parts.push("null");
        else
          serialize(value[index], stack, parts);
      }
      parts.push("]");
      return;
    }
    const entries = [];
    for (const key of Object.keys(value)) {
      const own = readOwnData2(value, key);
      if (!own.ok || own.value === void 0 || typeof own.value === "function" || typeof own.value === "symbol") {
        continue;
      }
      entries.push({ key, value: own.value });
    }
    entries.sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
    parts.push("{");
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (!entry)
        continue;
      if (index > 0)
        parts.push(",");
      parts.push(encodeJsonString(entry.key));
      parts.push(":");
      serialize(entry.value, stack, parts);
    }
    parts.push("}");
  } finally {
    stack.delete(value);
  }
}
function encodeNumber(value) {
  if (!Number.isFinite(value)) {
    throw new CanonicalizationError2("non_finite_number", "NaN and Infinity cannot be canonicalized");
  }
  return JSON.stringify(Object.is(value, -0) ? 0 : value);
}
function encodeJsonString(value) {
  assertNoLoneSurrogate(value);
  const parts = ['"'];
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 34)
      parts.push('\\"');
    else if (code === 92)
      parts.push("\\\\");
    else if (code === 8)
      parts.push("\\b");
    else if (code === 9)
      parts.push("\\t");
    else if (code === 10)
      parts.push("\\n");
    else if (code === 12)
      parts.push("\\f");
    else if (code === 13)
      parts.push("\\r");
    else if (code < 32)
      parts.push(`\\u${code.toString(16).padStart(4, "0")}`);
    else if (code >= 55296 && code <= 56319) {
      parts.push(value.charAt(index), value.charAt(index + 1));
      index += 1;
    } else
      parts.push(value.charAt(index));
  }
  parts.push('"');
  return parts.join("");
}
function assertNoLoneSurrogate(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 55296 && code <= 56319) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isFinite(next) || next < 56320 || next > 57343) {
        throw new CanonicalizationError2("lone_surrogate", "lone surrogate in JSON string");
      }
      index += 1;
      continue;
    }
    if (code >= 56320 && code <= 57343) {
      throw new CanonicalizationError2("lone_surrogate", "lone surrogate in JSON string");
    }
  }
}
var objectToString = Object.prototype.toString;
var UNSUPPORTED_TAGS = /* @__PURE__ */ new Set([
  "[object Date]",
  "[object RegExp]",
  "[object Map]",
  "[object Set]",
  "[object WeakMap]",
  "[object WeakSet]",
  "[object ArrayBuffer]",
  "[object DataView]",
  "[object SharedArrayBuffer]",
  "[object Promise]",
  "[object Error]",
  "[object Number]",
  "[object String]",
  "[object Boolean]",
  "[object BigInt]",
  "[object Int8Array]",
  "[object Uint8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
  "[object Float32Array]",
  "[object Float64Array]",
  "[object BigInt64Array]",
  "[object BigUint64Array]"
]);
function assertSupportedContainer2(value) {
  const tag = objectToString.call(value);
  if (UNSUPPORTED_TAGS.has(tag)) {
    throw new CanonicalizationError2("unsupported_type", `${tag} cannot be canonicalized`);
  }
}
function readOwnData2(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !descriptor.enumerable)
    return { ok: false };
  if (descriptor.get || descriptor.set) {
    throw new CanonicalizationError2("unsupported_type", "accessor properties cannot be canonicalized");
  }
  return { ok: true, value: descriptor.value };
}

// ../../packages/db/dist/knowledge/vocab.js
var NODE_KINDS2 = [
  { kind: "decision", isRequirement: false },
  { kind: "spec_item", isRequirement: true },
  { kind: "edge_case", isRequirement: true },
  { kind: "rule", isRequirement: true },
  { kind: "journey", isRequirement: true },
  { kind: "contract", isRequirement: false },
  { kind: "arch_node", isRequirement: false },
  { kind: "research_fact", isRequirement: false },
  { kind: "plan", isRequirement: false },
  { kind: "feature", isRequirement: false },
  { kind: "task", isRequirement: false },
  { kind: "check", isRequirement: false },
  { kind: "waiver", isRequirement: false },
  { kind: "ccr", isRequirement: false },
  { kind: "source", isRequirement: false },
  { kind: "asset", isRequirement: false },
  { kind: "comment", isRequirement: false }
];
var EDGE_TYPES2 = [
  { type: "implements", invalidates: true },
  { type: "verifies", invalidates: true },
  { type: "consumes_contract", invalidates: true },
  { type: "produces_contract", invalidates: true },
  { type: "obeys", invalidates: true },
  { type: "handles_edge_case", invalidates: true },
  { type: "derived_from", invalidates: true },
  { type: "depends_on", invalidates: true },
  { type: "waives", invalidates: true },
  { type: "belongs_to", invalidates: false },
  { type: "documents", invalidates: false },
  { type: "cites", invalidates: false },
  { type: "comments_on", invalidates: false },
  { type: "supersedes", invalidates: false }
];
var ADDITIVE_EDGE_TYPES = [
  { type: "expands", invalidates: true },
  { type: "contradicts", invalidates: true },
  { type: "informs", invalidates: true },
  { type: "waits_on", invalidates: false }
];
var SETTLED_BASES2 = [
  "explicit",
  "derived",
  "delegated",
  "defaulted",
  "proposed",
  "observed"
];
var CHANGE_SET_ORIGINS = [
  "chat",
  "markdown_edit",
  "research",
  "planner",
  "sweep",
  "undo",
  "intake",
  "kernel",
  "import"
];
var NODE_STATUSES2 = ["draft", "active", "retired", "superseded"];
var TURN_AUTHORS = ["developer", "harness"];
var EVIDENCE_SOURCE_KINDS = ["turn", "source", "repo", "research"];
var UPDATE_CLASSES = ["cosmetic", "clarifying", "compatible", "breaking"];
var ADDITIVE_NODE_KINDS = [{ kind: "component", isRequirement: false }];
var nodeKindSet = /* @__PURE__ */ new Set([
  ...NODE_KINDS2.map((row) => row.kind),
  ...ADDITIVE_NODE_KINDS.map((row) => row.kind)
]);
var edgeTypeSet = new Set(EDGE_TYPES2.map((row) => row.type));
var additiveEdgeTypeSet = new Set(ADDITIVE_EDGE_TYPES.map((row) => row.type));
var basisSet = new Set(SETTLED_BASES2);
var originSet = new Set(CHANGE_SET_ORIGINS);
var statusSet = new Set(NODE_STATUSES2);
var updateClassSet = new Set(UPDATE_CLASSES);
var turnAuthorSet = new Set(TURN_AUTHORS);
var evidenceSourceSet = new Set(EVIDENCE_SOURCE_KINDS);
function isNodeKind2(value) {
  return nodeKindSet.has(value);
}
function isEdgeType2(value) {
  return edgeTypeSet.has(value) || additiveEdgeTypeSet.has(value);
}
function isSettledBasis2(value) {
  return basisSet.has(value);
}
function isChangeSetOrigin(value) {
  return originSet.has(value);
}
function isNodeStatus2(value) {
  return statusSet.has(value);
}
function isUpdateClass(value) {
  return updateClassSet.has(value);
}
function isTurnAuthor(value) {
  return turnAuthorSet.has(value);
}
function isEvidenceSourceKind(value) {
  return evidenceSourceSet.has(value);
}

// ../../packages/db/dist/knowledge/repo.js
var IMPACT_NODE_RETURN = 5e3;
var IMPACT_PARTIAL_ROWS = 5001;
var IMPACT_MAX_DEPTH = 6;
var IMPACT_TIME_BUDGET_MS = 50;
var PAGE_LIMIT = 500;
var KnowledgeGraphRepo = class {
  connection;
  catalog;
  depth = 0;
  statements = /* @__PURE__ */ new Map();
  constructor(connection, catalog) {
    this.connection = connection;
    this.catalog = catalog;
  }
  close() {
    this.statements.clear();
    this.connection.close();
  }
  currentRevision() {
    return this.readLastRev();
  }
  commitChangeSet(proposal) {
    this.assertProposal(proposal);
    if (this.depth > 0)
      throw new KnowledgeBarrierError();
    return this.immediate(() => {
      try {
        return this.applyCommit(proposal);
      } catch (error) {
        if (error instanceof KnowledgeGraphError)
          throw error;
        throw wrapSqlite(error);
      }
    });
  }
  getNode(id) {
    return this.readNode(id);
  }
  getNodeAsOf(id, rev) {
    assertRev(rev);
    const found = this.cached("asof-node", `SELECT id, version, kind, title, status FROM (${this.catalog.sql("asof_nodes")}) WHERE id = :id`).get({ rev, id });
    if (!found)
      return null;
    const version = mustInt(found.version);
    const history = this.cached("node-version", `SELECT content_hash, text, fields, valid_from_rev, valid_to_rev
         FROM node_versions WHERE id = :id AND version = :version`).get({ id, version });
    if (!history)
      throw new HistoryDriftError(`node_versions is missing ${id}@${String(version)}`);
    return {
      id: mustString(found.id),
      version,
      kind: mustString(found.kind),
      title: mustString(found.title),
      status: mustStatus(found.status),
      text: mustString(history.text),
      fields: parseJson(mustString(history.fields)),
      contentHash: mustString(history.content_hash),
      validFromRev: mustInt(history.valid_from_rev),
      validToRev: history.valid_to_rev == null ? null : mustInt(history.valid_to_rev)
    };
  }
  getEdgesAsOf(rev, query = {}) {
    assertRev(rev);
    const limit = clampLimit(query.limit);
    const after = query.after === void 0 ? { src: "", type: "", dst: "" } : decodeEdgeCursor(query.after);
    const rows = this.cached("asof-edges-page", `SELECT src, type, dst FROM (${this.catalog.sql("asof_edges")})
        WHERE src > :after_src
           OR (src = :after_src AND type > :after_type)
           OR (src = :after_src AND type = :after_type AND dst > :after_dst)
        ORDER BY src, type, dst
        LIMIT :limit`).all({
      rev,
      after_src: after.src,
      after_type: after.type,
      after_dst: after.dst,
      limit: limit + 1
    });
    const hasMore = rows.length > limit;
    const edges = rows.slice(0, limit).map(mapEdge);
    const last = edges[edges.length - 1];
    return {
      edges,
      nextCursor: hasMore && last ? encodeEdgeCursor(last) : null,
      hasMore
    };
  }
  getSnapshotAsOf(rev, query = {}) {
    assertRev(rev);
    const limit = clampLimit(query.limit);
    const nodeAfter = query.nodeAfter === void 0 ? "" : decodeCursor(query.nodeAfter);
    const edgeAfter = query.edgeAfter === void 0 ? { src: "", type: "", dst: "" } : decodeEdgeCursor(query.edgeAfter);
    const nodeRows = this.cached("asof-nodes-page", `SELECT id, version, kind, title, status FROM (${this.catalog.sql("asof_nodes")})
        WHERE id > :after_id
        ORDER BY id
        LIMIT :limit`).all({ rev, after_id: nodeAfter, limit: limit + 1 });
    const edgeRows = this.cached("asof-edges-page", `SELECT src, type, dst FROM (${this.catalog.sql("asof_edges")})
        WHERE src > :after_src
           OR (src = :after_src AND type > :after_type)
           OR (src = :after_src AND type = :after_type AND dst > :after_dst)
        ORDER BY src, type, dst
        LIMIT :limit`).all({
      rev,
      after_src: edgeAfter.src,
      after_type: edgeAfter.type,
      after_dst: edgeAfter.dst,
      limit: limit + 1
    });
    const hasMoreNodes = nodeRows.length > limit;
    const hasMoreEdges = edgeRows.length > limit;
    const nodes = nodeRows.slice(0, limit).map((row) => ({
      id: mustString(row.id),
      version: mustInt(row.version),
      kind: mustString(row.kind),
      title: mustString(row.title),
      status: mustStatus(row.status)
    }));
    const edges = edgeRows.slice(0, limit).map(mapEdge);
    const lastNode = nodes[nodes.length - 1];
    const lastEdge = edges[edges.length - 1];
    return {
      rev,
      nodes,
      edges,
      nodesNextCursor: hasMoreNodes && lastNode ? encodeCursor(lastNode.id) : null,
      edgesNextCursor: hasMoreEdges && lastEdge ? encodeEdgeCursor(lastEdge) : null,
      hasMoreNodes,
      hasMoreEdges,
      hasMore: hasMoreNodes || hasMoreEdges
    };
  }
  impactWalk(startId, maxDepth = IMPACT_MAX_DEPTH) {
    if (!Number.isSafeInteger(maxDepth)) {
      throw new InvalidProposalError("impact depth must be an integer");
    }
    const depth = Math.min(IMPACT_MAX_DEPTH, Math.max(0, maxDepth));
    const started = performance.now();
    const rows = this.catalog.all("impact_walk", { start: startId, max_depth: depth });
    const elapsedMs = performance.now() - started;
    const sorted = rows.map((row) => ({ id: mustString(row.id), depth: mustInt(row.depth) })).sort((left, right) => left.depth - right.depth || compareText(left.id, right.id));
    const hitNodeCap = sorted.length >= IMPACT_PARTIAL_ROWS;
    const nodes = hitNodeCap ? sorted.slice(0, IMPACT_NODE_RETURN) : sorted;
    let reason;
    let frontier = [];
    if (hitNodeCap) {
      reason = "node_cap_exceeded";
      frontier = this.missingInbound(nodes.map((node) => node.id));
    } else {
      const boundary = nodes.filter((node) => node.depth === depth).map((node) => node.id);
      if (boundary.length > 0) {
        const included = new Set(nodes.map((node) => node.id));
        frontier = this.missingInbound(boundary).filter((id) => !included.has(id));
        if (frontier.length > 0)
          reason = "depth_cap";
      }
      if (!reason && elapsedMs > IMPACT_TIME_BUDGET_MS)
        reason = "time_budget_exceeded";
    }
    const result = {
      nodes,
      partial: reason !== void 0,
      frontier,
      elapsedMs
    };
    if (reason)
      return { ...result, reason };
    return result;
  }
  allocateEntityId(prefix) {
    formatEntityId2(prefix, 1);
    return this.immediate(() => this.allocateInside(prefix));
  }
  recordTurn(input2) {
    if (!isTurnAuthor(input2.author))
      throw new InvalidProposalError("turn author must be developer or harness");
    if (!input2.id)
      throw new InvalidProposalError("turn id is required");
    const createdAt = input2.createdAt ?? Date.now();
    assertTimestamp(createdAt);
    const record = {
      id: input2.id,
      author: input2.author,
      target: input2.target ?? null,
      text: normalizeNfc2(input2.text),
      audioArtifact: input2.audioArtifact == null ? null : normalizeNfc2(input2.audioArtifact),
      createdAt
    };
    this.immediate(() => {
      this.connection.prepare(`INSERT INTO turns(id, author, target, text, audio_artifact, redacted, created_at)
           VALUES (:id, :author, :target, :text, :audio_artifact, 0, :created_at)`).run({
        id: record.id,
        author: record.author,
        target: record.target,
        text: record.text,
        audio_artifact: record.audioArtifact,
        created_at: record.createdAt
      });
    });
    return record;
  }
  recordEvidence(input2) {
    if (!isEvidenceSourceKind(input2.sourceKind)) {
      throw new InvalidProposalError("evidence source_kind is not valid");
    }
    if (!Number.isSafeInteger(input2.nodeVersion) || input2.nodeVersion < 1) {
      throw new InvalidProposalError("evidence nodeVersion must be an integer >= 1");
    }
    const quote = normalizeNfc2(input2.quote);
    const locatorValue = normalizeNfc2(input2.locator);
    const locator = canonicalizeJson2(locatorValue);
    const sourceRef = normalizeNfc2(input2.sourceRef);
    const sourceHash = input2.sourceHash == null ? null : normalizeNfc2(input2.sourceHash);
    const verified = input2.verified === true ? 1 : 0;
    const id = this.immediate(() => {
      const version = this.connection.prepare("SELECT 1 AS ok FROM node_versions WHERE id = :id AND version = :version").get({ id: input2.node, version: input2.nodeVersion });
      if (!version)
        throw new UnknownNodeVersionError(input2.node, input2.nodeVersion);
      const inserted = this.connection.prepare(`INSERT INTO evidence(node, node_version, source_kind, source_ref, source_hash, locator, quote, verified)
           VALUES (:node, :node_version, :source_kind, :source_ref, :source_hash, :locator, :quote, :verified)`).run({
        node: input2.node,
        node_version: input2.nodeVersion,
        source_kind: input2.sourceKind,
        source_ref: sourceRef,
        source_hash: sourceHash,
        locator,
        quote,
        verified
      });
      return inserted.lastInsertRowid;
    });
    return {
      id,
      node: input2.node,
      nodeVersion: input2.nodeVersion,
      sourceKind: input2.sourceKind,
      sourceRef,
      sourceHash,
      locator: locatorValue,
      quote,
      verified: verified === 1
    };
  }
  exportDirtyNodes(lastRev) {
    return this.getDirtyNodesSince(lastRev);
  }
  getDirtyNodesSince(lastRev) {
    assertRev(lastRev);
    const rows = this.catalog.all("export_dirty_nodes", { last_rev: lastRev });
    const ids = /* @__PURE__ */ new Set();
    for (const row of rows) {
      const id = row.id ?? row.src;
      ids.add(mustString(id));
    }
    return [...ids].sort(compareText);
  }
  getEdgeSetVersion(nodeId, dir, edgeType) {
    if (dir !== "in" && dir !== "out")
      throw new InvalidProposalError("edge direction must be in or out");
    if (!isEdgeType2(edgeType))
      throw new InvalidProposalError(`unknown edge type ${edgeType}`);
    const row = this.connection.prepare("SELECT version FROM edge_set_versions WHERE node = :node AND dir = :dir AND type = :type").get({ node: nodeId, dir, type: edgeType });
    if (!row)
      return 0;
    return mustInt(row.version);
  }
  applyCommit(proposal) {
    if (proposal.id) {
      const existing = this.connection.prepare("SELECT rev FROM change_sets WHERE id = :id").get({ id: proposal.id });
      if (existing?.rev != null) {
        return {
          rev: mustInt(existing.rev),
          changeSetId: proposal.id,
          noop: false,
          idempotent: true
        };
      }
    }
    const reads = proposal.reads ?? [];
    const stale = this.staleReads(reads);
    if (stale.length > 0)
      throw new StaleReadSetError(stale);
    const planned = (proposal.nodes ?? []).map((node) => this.planNode(node));
    const material = planned.some((node) => node.action !== "noop") || (proposal.edges ?? []).length > 0;
    if (!material) {
      return { rev: this.readLastRev(), changeSetId: null, noop: true, idempotent: false };
    }
    const rev = this.readLastRev() + 1;
    const changeSetId = proposal.id ?? this.allocateInside("CS-");
    const createdAt = proposal.createdAt ?? Date.now();
    this.cached("insert-change-set", `INSERT INTO change_sets(id, rev, origin, origin_ref, author, created_at, summary)
       VALUES (:id, :rev, :origin, :origin_ref, :author, :created_at, :summary)`).run({
      id: changeSetId,
      rev,
      origin: proposal.origin,
      origin_ref: optionalText2(proposal.originRef),
      author: normalizeNfc2(proposal.author),
      created_at: createdAt,
      summary: optionalText2(proposal.summary)
    });
    this.insertReads(changeSetId, reads);
    for (const node of planned)
      this.applyNode(node, changeSetId, rev);
    for (const edge of proposal.edges ?? []) {
      if (edge.op === "retire")
        this.retireEdge(edge, rev);
    }
    for (const edge of proposal.edges ?? []) {
      if (edge.op === "create")
        this.createEdge(edge, changeSetId, rev);
    }
    const bumped = this.cached("bump-rev", "UPDATE meta SET value = :rev WHERE key = 'last_rev'").run({
      rev: String(rev)
    });
    if (bumped.changes !== 1)
      throw new InvalidProposalError("meta.last_rev is missing");
    return { rev, changeSetId, noop: false, idempotent: false };
  }
  planNode(mutation) {
    if (mutation.op === "create")
      return this.planCreate(mutation);
    const current = this.readNode(mutation.id);
    if (!current)
      throw new UnknownNodeError(mutation.id);
    if (mutation.op === "retire") {
      return this.planReplacement(current, {
        title: current.title,
        text: current.text,
        fields: current.fields,
        status: mutation.status ?? "retired",
        ownerRole: current.ownerRole,
        changeClass: "retired"
      });
    }
    const status = mutation.status ?? current.status;
    const changeClass = status === "retired" || status === "superseded" ? "retired" : mutation.class;
    return this.planReplacement(current, {
      title: mutation.title === void 0 ? current.title : mutation.title,
      text: mutation.text === void 0 ? current.text : mutation.text,
      fields: mutation.fields === void 0 ? current.fields : mutation.fields,
      status,
      ownerRole: mutation.ownerRole === void 0 ? current.ownerRole : mutation.ownerRole,
      changeClass
    });
  }
  planCreate(mutation) {
    const id = mutation.id ?? this.allocateInside(requiredPrefix(mutation.idPrefix));
    const title = normalizeNfc2(mutation.title);
    const text2 = normalizeNfc2(mutation.text ?? "");
    const fields = canonicalNameFields(normalizeNfc2(mutation.fields === void 0 ? {} : mutation.fields));
    this.assertBasis(fields);
    const status = mutation.status ?? "active";
    return {
      action: "create",
      id,
      kind: mutation.kind,
      version: 1,
      previousVersion: null,
      title,
      text: text2,
      fieldsJson: canonicalizeJson2(fields),
      status,
      ownerRole: optionalStoredText(mutation.ownerRole),
      contentHash: prefixedContentHash({ kind: mutation.kind, title, text: text2, fields }),
      changeClass: "created"
    };
  }
  planReplacement(current, next) {
    const title = normalizeNfc2(next.title);
    const text2 = normalizeNfc2(next.text);
    const fields = canonicalNameFields(normalizeNfc2(next.fields));
    this.assertBasis(fields);
    const contentHash = prefixedContentHash({ kind: current.kind, title, text: text2, fields });
    const ownerRole = next.ownerRole === null ? null : normalizeNfc2(next.ownerRole);
    const sameContent = contentHash === current.contentHash && next.status === current.status;
    return {
      action: sameContent ? ownerRole === current.ownerRole ? "noop" : "owner" : "replace",
      id: current.id,
      kind: current.kind,
      version: sameContent ? current.version : current.version + 1,
      previousVersion: current.version,
      title,
      text: text2,
      fieldsJson: canonicalizeJson2(fields),
      status: next.status,
      ownerRole,
      contentHash,
      changeClass: next.changeClass
    };
  }
  applyNode(node, changeSetId, rev) {
    if (node.action === "noop")
      return;
    if (node.action === "owner") {
      const updated = this.cached("owner-role", "UPDATE nodes SET owner_role = :owner_role WHERE id = :id AND version = :version").run({ owner_role: node.ownerRole, id: node.id, version: node.version });
      if (updated.changes !== 1)
        throw new UnknownNodeError(node.id);
      return;
    }
    if (node.action === "create") {
      try {
        this.cached("insert-node", `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, owner_role, change_set, created_rev, updated_rev)
           VALUES (:id, :kind, :version, :content_hash, :title, :text, :fields, :status, :owner_role, :change_set, :rev, :rev)`).run({
          id: node.id,
          kind: node.kind,
          version: node.version,
          content_hash: node.contentHash,
          title: node.title,
          text: node.text,
          fields: node.fieldsJson,
          status: node.status,
          owner_role: node.ownerRole,
          change_set: changeSetId,
          rev
        });
      } catch (error) {
        throw this.enrichDuplicateLogicalName(error, node);
      }
    } else {
      let updated;
      try {
        updated = this.cached("update-node", `UPDATE nodes
              SET version = :version, content_hash = :content_hash, title = :title, text = :text,
                  fields = :fields, status = :status, owner_role = :owner_role,
                  change_set = :change_set, updated_rev = :rev
            WHERE id = :id AND version = :previous_version`).run({
          id: node.id,
          version: node.version,
          previous_version: node.previousVersion,
          content_hash: node.contentHash,
          title: node.title,
          text: node.text,
          fields: node.fieldsJson,
          status: node.status,
          owner_role: node.ownerRole,
          change_set: changeSetId,
          rev
        });
      } catch (error) {
        throw this.enrichDuplicateLogicalName(error, node);
      }
      if (updated.changes !== 1)
        throw new UnknownNodeError(node.id);
    }
    this.cached("insert-node-change", `INSERT INTO node_changes(change_set, id, old_version, new_version, class)
       VALUES (:change_set, :id, :old_version, :new_version, :class)`).run({
      change_set: changeSetId,
      id: node.id,
      old_version: node.previousVersion,
      new_version: node.version,
      class: node.changeClass
    });
  }
  createEdge(edge, changeSetId, rev) {
    this.cached("insert-edge", `INSERT INTO edges(src, type, dst, dst_version_pin, change_set, valid_from_rev)
       VALUES (:src, :type, :dst, :dst_version_pin, :change_set, :rev)`).run({
      src: edge.src,
      type: edge.type,
      dst: edge.dst,
      dst_version_pin: edge.dstVersionPin ?? null,
      change_set: changeSetId,
      rev
    });
  }
  retireEdge(edge, rev) {
    const updated = this.cached("retire-edge", `UPDATE edges SET valid_to_rev = :rev
        WHERE src = :src AND type = :type AND dst = :dst AND valid_to_rev IS NULL`).run({ rev, src: edge.src, type: edge.type, dst: edge.dst });
    if (updated.changes !== 1) {
      throw new EdgeNotCurrentError(`no current edge ${edge.src} -${edge.type}-> ${edge.dst}`);
    }
  }
  insertReads(changeSetId, reads) {
    const statement = this.cached("insert-read", `INSERT INTO change_set_reads(change_set, target, dir, edge_type, version)
       VALUES (:change_set, :target, :dir, :edge_type, :version)`);
    for (const read of reads) {
      if ("dir" in read) {
        statement.run({
          change_set: changeSetId,
          target: read.target,
          dir: read.dir,
          edge_type: read.edgeType,
          version: read.version
        });
      } else {
        statement.run({
          change_set: changeSetId,
          target: read.target,
          dir: "",
          edge_type: "",
          version: read.version
        });
      }
    }
  }
  staleReads(reads) {
    if (reads.length === 0)
      return [];
    const payload = JSON.stringify(reads.map((read) => "dir" in read ? { id: read.target, dir: read.dir, type: read.edgeType, v: read.version } : { id: read.target, v: read.version }));
    return this.catalog.all("validate_change_set_reads", { reads: payload }).map(mapStale);
  }
  missingInbound(included) {
    if (included.length === 0)
      return [];
    const rows = this.cached("missing-inbound", `SELECT DISTINCT e.src AS id
         FROM edges e
         JOIN edge_types t ON t.type = e.type AND t.invalidates = 1
        WHERE e.valid_to_rev IS NULL
          AND e.dst IN (SELECT value FROM json_each(:included))
          AND e.src NOT IN (SELECT value FROM json_each(:included))
        ORDER BY e.src`).all({ included: JSON.stringify(included) });
    return rows.map((row) => mustString(row.id));
  }
  allocateInside(prefix) {
    const row = this.catalog.get("allocate_id", { prefix });
    if (!row)
      throw new InvalidProposalError(`allocate_id returned no row for ${prefix}`);
    return formatEntityId2(prefix, mustInt(row.n));
  }
  readLastRev() {
    const row = this.connection.prepare("SELECT value FROM meta WHERE key = 'last_rev'").get();
    if (!row)
      return 0;
    return mustInt(row.value);
  }
  readNode(id) {
    const row = this.cached("select-node", `SELECT nid, id, kind, version, content_hash, title, text, fields, status, feature, basis,
              owner_role, change_set, created_rev, updated_rev
         FROM nodes WHERE id = :id`).get({ id });
    if (!row)
      return null;
    return {
      nid: mustInt(row.nid),
      id: mustString(row.id),
      kind: mustString(row.kind),
      version: mustInt(row.version),
      contentHash: mustString(row.content_hash),
      title: mustString(row.title),
      text: mustString(row.text),
      fields: parseJson(mustString(row.fields)),
      status: mustStatus(row.status),
      feature: row.feature == null ? null : mustString(row.feature),
      basis: row.basis == null ? null : mustString(row.basis),
      ownerRole: row.owner_role == null ? null : mustString(row.owner_role),
      changeSetId: mustString(row.change_set),
      createdRev: mustInt(row.created_rev),
      updatedRev: mustInt(row.updated_rev)
    };
  }
  assertProposal(proposal) {
    if (!isChangeSetOrigin(proposal.origin))
      throw new InvalidProposalError("unknown change set origin");
    if (typeof proposal.author !== "string" || proposal.author.length === 0) {
      throw new InvalidProposalError("author is required");
    }
    if (proposal.createdAt !== void 0)
      assertTimestamp(proposal.createdAt);
    if (proposal.id !== void 0 && proposal.id.length === 0)
      throw new InvalidProposalError("change set id is empty");
    const reads = proposal.reads ?? [];
    const seenReads = /* @__PURE__ */ new Set();
    for (const read of reads)
      this.assertRead(read, seenReads);
    const seenNodes = /* @__PURE__ */ new Set();
    for (const node of proposal.nodes ?? []) {
      this.assertNode(node, seenNodes);
    }
    const seenEdges = /* @__PURE__ */ new Set();
    for (const edge of proposal.edges ?? [])
      this.assertEdge(edge, seenEdges);
  }
  assertRead(read, seen) {
    if (typeof read.target !== "string" || read.target.length === 0) {
      throw new InvalidProposalError("read target is required");
    }
    if (!Number.isSafeInteger(read.version) || read.version < 0) {
      throw new InvalidProposalError("read version must be an integer >= 0");
    }
    const key = "dir" in read ? `${read.target}\0${read.dir}\0${read.edgeType}` : `${read.target}\0\0`;
    if (seen.has(key))
      throw new InvalidProposalError(`duplicate read ${read.target}`);
    seen.add(key);
    if ("dir" in read) {
      if (read.dir !== "in" && read.dir !== "out")
        throw new InvalidProposalError("edge read dir must be in or out");
      if (!isEdgeType2(read.edgeType))
        throw new InvalidProposalError(`unknown edge type ${read.edgeType}`);
    }
  }
  assertNode(node, seen) {
    if (node.op === "create") {
      if (!isNodeKind2(node.kind))
        throw new InvalidProposalError(`unknown node kind ${node.kind}`);
      if (typeof node.title !== "string")
        throw new InvalidProposalError("node title is required");
      if (node.id !== void 0 && node.id.length === 0)
        throw new InvalidProposalError("node id is empty");
      if (node.id === void 0 && (node.idPrefix === void 0 || node.idPrefix.length === 0)) {
        throw new InvalidProposalError("node create requires id or idPrefix");
      }
      if (node.status !== void 0 && node.status !== "draft" && node.status !== "active") {
        throw new InvalidProposalError("new nodes are draft or active; retire them in a later revision");
      }
      if (node.fields !== void 0 && !isJsonObject(node.fields)) {
        throw new InvalidProposalError("node fields must be a JSON object");
      }
      this.assertBasis(node.fields === void 0 ? {} : node.fields);
      const key = node.id ?? `prefix:${node.idPrefix ?? ""}:${String(seen.size)}`;
      if (node.id) {
        if (seen.has(node.id))
          throw new InvalidProposalError(`duplicate node mutation ${node.id}`);
        seen.add(node.id);
      } else {
        seen.add(key);
      }
      return;
    }
    if (!node.id)
      throw new InvalidProposalError("node id is required");
    if (seen.has(node.id))
      throw new InvalidProposalError(`duplicate node mutation ${node.id}`);
    seen.add(node.id);
    if (node.op === "update") {
      if (!isUpdateClass(node.class))
        throw new InvalidProposalError("update class is not a content class");
      if (node.status !== void 0 && !isNodeStatus2(node.status))
        throw new InvalidProposalError("unknown node status");
      if (node.fields !== void 0 && !isJsonObject(node.fields)) {
        throw new InvalidProposalError("node fields must be a JSON object");
      }
      if (node.fields !== void 0)
        this.assertBasis(node.fields);
      return;
    }
    if (node.status !== void 0 && node.status !== "retired" && node.status !== "superseded") {
      throw new InvalidProposalError("retire status must be retired or superseded");
    }
  }
  assertEdge(edge, seen) {
    if (!edge.src || !edge.dst)
      throw new InvalidProposalError("edge src and dst are required");
    if (!isEdgeType2(edge.type))
      throw new InvalidProposalError(`unknown edge type ${edge.type}`);
    const key = `${edge.op}\0${edge.src}\0${edge.type}\0${edge.dst}`;
    if (seen.has(key))
      throw new InvalidProposalError(`duplicate edge ${edge.src} -${edge.type}-> ${edge.dst}`);
    seen.add(key);
    if (edge.op === "create" && edge.dstVersionPin != null) {
      if (!Number.isSafeInteger(edge.dstVersionPin) || edge.dstVersionPin < 1) {
        throw new InvalidProposalError("dstVersionPin must be an integer >= 1");
      }
    }
  }
  assertBasis(fields) {
    if (!isJsonObject(fields) || !Object.prototype.hasOwnProperty.call(fields, "basis"))
      return;
    const basis = fields.basis;
    if (typeof basis !== "string" || !isSettledBasis2(basis)) {
      throw new InvalidBasisError(`fields.basis must be one of ${SETTLED_BASES2.join(", ")}`);
    }
  }
  enrichDuplicateLogicalName(error, node) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    if (!/UNIQUE constraint failed: names/i.test(rawMessage)) {
      return error instanceof Error ? error : new Error(rawMessage);
    }
    let fields;
    try {
      fields = JSON.parse(node.fieldsJson);
    } catch {
      fields = void 0;
    }
    const names = isJsonObject(fields) && Array.isArray(fields.names) ? fields.names : [];
    const seen = /* @__PURE__ */ new Set();
    for (const entry of names) {
      if (!isJsonObject(entry) || typeof entry.kind !== "string" || typeof entry.value !== "string")
        continue;
      const key = `${entry.kind}\0${entry.value}`;
      if (seen.has(key)) {
        return new DuplicateLogicalNameError(`${rawMessage} (${entry.kind} "${entry.value}" duplicated inside node ${node.id})`);
      }
      seen.add(key);
      const owner = this.connection.prepare("SELECT owner_node FROM names WHERE kind = :kind AND value = :value").get({ kind: entry.kind, value: entry.value });
      const ownerNode = owner && typeof owner.owner_node === "string" ? owner.owner_node : null;
      if (ownerNode && ownerNode !== node.id) {
        return new DuplicateLogicalNameError(`${rawMessage} (${entry.kind} "${entry.value}" already owned by ${ownerNode}; conflicting node ${node.id})`);
      }
    }
    return new DuplicateLogicalNameError(`${rawMessage} (conflicting node ${node.id})`);
  }
  immediate(run) {
    if (this.depth > 0)
      return run();
    try {
      this.connection.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (isOpenTransaction(error))
        throw new KnowledgeBarrierError();
      throw error;
    }
    this.depth = 1;
    try {
      const value = run();
      this.connection.exec("COMMIT");
      return value;
    } catch (error) {
      this.rollbackQuietly();
      throw error;
    } finally {
      this.depth = 0;
    }
  }
  rollbackQuietly() {
    try {
      this.connection.exec("ROLLBACK");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!/transaction/i.test(message))
        throw error;
    }
  }
  cached(key, sql) {
    const existing = this.statements.get(key);
    if (existing)
      return existing;
    const statement = this.connection.prepare(sql);
    this.statements.set(key, statement);
    return statement;
  }
};
function mapStale(row) {
  const target = mustString(row.target);
  const readVersion = mustInt(row.read_version);
  const currentVersion = row.current_version == null ? null : mustInt(row.current_version);
  if (row.dir === "in" || row.dir === "out") {
    return {
      target,
      dir: row.dir,
      edgeType: mustString(row.edge_type),
      readVersion,
      currentVersion
    };
  }
  return { target, readVersion, currentVersion };
}
function mapEdge(row) {
  return { src: mustString(row.src), type: mustString(row.type), dst: mustString(row.dst) };
}
function wrapSqlite(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("node change requires version + 1"))
    return new NodeVersionGuardError(message);
  if (message.includes("nodes are retired, never deleted"))
    return new NodeDeletionForbiddenError(message);
  if (/basis/i.test(message) && /CHECK/i.test(message))
    return new InvalidBasisError(message);
  if (/valid_to_rev/i.test(message) && /CHECK/i.test(message))
    return new EdgeIntervalError(message);
  if (/UNIQUE constraint failed: nodes/i.test(message))
    return new DuplicateNodeIdError(message);
  if (/UNIQUE constraint failed: edges/i.test(message))
    return new DuplicateCurrentEdgeError(message);
  if (/UNIQUE constraint failed: names/i.test(message))
    return new DuplicateLogicalNameError(message);
  if (/FOREIGN KEY constraint failed/i.test(message))
    return new DanglingReferenceError(message);
  return error instanceof Error ? error : new KnowledgeGraphError("sqlite", message);
}
function optionalText2(value) {
  if (value == null)
    return null;
  return normalizeNfc2(value);
}
function optionalStoredText(value) {
  if (value == null)
    return null;
  return normalizeNfc2(value);
}
function requiredPrefix(prefix) {
  if (!prefix)
    throw new InvalidProposalError("node create requires id or idPrefix");
  formatEntityId2(prefix, 1);
  return prefix;
}
function assertRev(rev) {
  if (!Number.isSafeInteger(rev) || rev < 0)
    throw new InvalidProposalError("rev must be a non-negative integer");
}
function assertTimestamp(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InvalidProposalError("timestamps must be non-negative integers");
  }
}
function clampLimit(limit) {
  if (limit === void 0)
    return PAGE_LIMIT;
  if (!Number.isSafeInteger(limit))
    throw new InvalidProposalError("limit must be an integer");
  if (limit < 1)
    return 1;
  if (limit > PAGE_LIMIT)
    return PAGE_LIMIT;
  return limit;
}
function encodeCursor(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}
function decodeCursor(cursor) {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor))
    throw new InvalidCursorError("malformed cursor");
  const text2 = Buffer.from(cursor, "base64url").toString("utf8");
  if (!text2)
    throw new InvalidCursorError("malformed cursor");
  return text2;
}
function encodeEdgeCursor(edge) {
  return encodeCursor(JSON.stringify([edge.src, edge.type, edge.dst]));
}
function decodeEdgeCursor(cursor) {
  let parsed;
  try {
    parsed = JSON.parse(decodeCursor(cursor));
  } catch (error) {
    if (error instanceof InvalidCursorError)
      throw error;
    throw new InvalidCursorError("malformed edge cursor");
  }
  if (!Array.isArray(parsed) || parsed.length !== 3)
    throw new InvalidCursorError("malformed edge cursor");
  const src = parsed[0];
  const type = parsed[1];
  const dst = parsed[2];
  if (typeof src !== "string" || typeof type !== "string" || typeof dst !== "string") {
    throw new InvalidCursorError("malformed edge cursor");
  }
  return { src, type, dst };
}
function parseJson(text2) {
  return JSON.parse(text2);
}
function mustStatus(value) {
  const status = mustString(value);
  if (!isNodeStatus2(status))
    throw new HistoryDriftError(`unknown node status ${status}`);
  return status;
}
function mustString(value) {
  if (typeof value !== "string")
    throw new InvalidProposalError(`expected text, received ${typeof value}`);
  return value;
}
function mustInt(value) {
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number))
      throw new InvalidProposalError("integer out of range");
    return number;
  }
  if (typeof value === "number" && Number.isSafeInteger(value))
    return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number))
      return number;
  }
  throw new InvalidProposalError(`expected integer, received ${String(value)}`);
}
function compareText(left, right) {
  if (left < right)
    return -1;
  if (left > right)
    return 1;
  return 0;
}
function prefixedContentHash(node) {
  return toPrefixedSha256(computeNodeContentHash2(node));
}
function canonicalNameFields(fields) {
  if (!isJsonObject(fields) || !Object.prototype.hasOwnProperty.call(fields, "names"))
    return fields;
  const names = fields.names;
  if (!Array.isArray(names)) {
    throw new InvalidProposalError("fields.names must be an array of {kind, value} objects");
  }
  return { ...fields, names: names.map((entry, index) => normalizeNameEntry(entry, index)) };
}
function normalizeNameEntry(entry, index) {
  const label = `fields.names[${String(index)}]`;
  if (typeof entry === "string" || !isJsonObject(entry)) {
    throw new InvalidProposalError(`${label} must be an object {kind, value}`);
  }
  const kind = entry.kind;
  const value = entry.value;
  if (typeof kind !== "string" || kind.length === 0 || typeof value !== "string" || value.length === 0) {
    throw new InvalidProposalError(`${label} must include non-empty string kind and value`);
  }
  const stored = { kind, value };
  for (const key of Object.keys(entry)) {
    if (key === "kind" || key === "value")
      continue;
    const extra = entry[key];
    if (extra !== void 0)
      stored[key] = extra;
  }
  return stored;
}
function isJsonObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function isOpenTransaction(error) {
  return error instanceof Error && /transaction/i.test(error.message);
}

// ../../packages/db/dist/knowledge/sql.js
import { DatabaseSync as DatabaseSync7 } from "node:sqlite";

// ../../packages/db/dist/knowledge/project-bind.js
function bindKnowledgeGraph(stateDb) {
  const connection = sqlConnectionFromDriver(stateDb.writer);
  const catalog = loadQueryCatalog2(connection, loadCanonicalSqlAsset("queriesSql"));
  return new KnowledgeGraphRepo(connection, catalog);
}
function sqlConnectionFromDriver(connection) {
  return {
    exec(sql) {
      connection.exec(sql);
    },
    prepare(sql) {
      const statement = connection.prepare(sql);
      return {
        all(params = {}) {
          return statement.all(asDriverParams(params)).map(asRow);
        },
        get(params = {}) {
          const row = statement.get(asDriverParams(params));
          if (row === void 0 || row === null)
            return void 0;
          return asRow(row);
        },
        run(params = {}) {
          return asRun(statement.run(asDriverParams(params)));
        }
      };
    },
    close() {
      return;
    }
  };
}
function asDriverParams(params) {
  const bound = {};
  for (const key of Object.keys(params)) {
    bound[key] = asDriverValue(params[key]);
  }
  return bound;
}
function asDriverValue(value) {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (value instanceof Uint8Array)
    return Uint8Array.from(value);
  throw new Error("SQLite parameter is not a supported value");
}
function asRow(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("SQLite row was not an object");
  }
  const row = {};
  for (const key of Object.keys(value)) {
    row[key] = asSqlValue(Reflect.get(value, key));
  }
  return row;
}
function asSqlValue(value) {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (value instanceof Uint8Array)
    return Uint8Array.from(value);
  throw new Error("SQLite cell is not a supported value");
}
function asRun(result) {
  const lastInsertRowid = typeof result.lastInsertRowid === "bigint" ? Number(result.lastInsertRowid) : result.lastInsertRowid;
  if (!Number.isSafeInteger(lastInsertRowid)) {
    throw new Error("SQLite row id is outside the safe integer range");
  }
  return { changes: result.changes, lastInsertRowid };
}

// ../../packages/db/dist/registry/errors.js
var NameRegistryError = class extends Error {
  constructor(message, options) {
    super(message, options?.cause === void 0 ? void 0 : { cause: options.cause });
    this.name = new.target.name;
  }
};
var InvalidNameValueError = class extends NameRegistryError {
  kind;
  value;
  constructor(kind, value) {
    super(`Name ${kind} value ${JSON.stringify(value)} is not a valid logical name.`);
    this.kind = kind;
    this.value = value;
  }
};
var InvalidRelationError = class extends NameRegistryError {
  field;
  constructor(field, detail) {
    super(`Relation ${field} is not a node id or a list of node ids (${detail}).`);
    this.field = field;
  }
};

// ../../packages/db/dist/registry/name-kinds.js
var NAME_KINDS2 = [
  "http_route",
  "page_route",
  "db_table",
  "db_column",
  "db_index",
  "db_constraint",
  "env_var",
  "storage_key",
  "cookie_name",
  "cache_prefix",
  "event",
  "queue",
  "job",
  "permission",
  "feature_flag",
  "i18n_namespace",
  "cli_command"
];
var ROUTE_NAME_KINDS = ["http_route", "page_route"];
var WILDCARD_NAME_KINDS = ["cache_prefix", "permission", "i18n_namespace"];
var CASE_INSENSITIVE_NAME_KINDS = [
  "http_route",
  "page_route",
  "db_table",
  "db_column",
  "db_index",
  "db_constraint",
  "env_var"
];
var NAME_KIND_SET = new Set(NAME_KINDS2);
var ROUTE_KIND_SET = new Set(ROUTE_NAME_KINDS);
var WILDCARD_KIND_SET = new Set(WILDCARD_NAME_KINDS);
var CASE_INSENSITIVE_SET = new Set(CASE_INSENSITIVE_NAME_KINDS);

// ../../packages/db/dist/registry/route-segment-parser.js
var OPTIONAL_CATCHALL = /^\[\[\.\.\.([A-Za-z_][A-Za-z0-9_]*)\]\]$/;
var REQUIRED_CATCHALL = /^\[\.\.\.([A-Za-z_][A-Za-z0-9_]*)\]$/;
var BRACKET_PARAM = /^\[([A-Za-z_][A-Za-z0-9_]*)\]$/;
var COLON_PARAM = /^:([A-Za-z_][A-Za-z0-9_]*)(\?)?$/;
var BRACE_PARAM = /^\{([A-Za-z_][A-Za-z0-9_]*)(\?)?\}$/;
var RouteSegmentParser = class {
  parse(route, kind = "http_route") {
    if (typeof route !== "string" || route.length === 0 || route.length > 512) {
      throw new InvalidNameValueError(kind, String(route));
    }
    const trimmed = route.trim();
    if (!trimmed || /[\s?#\\]/.test(trimmed)) {
      throw new InvalidNameValueError(kind, route);
    }
    const slashed = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    const parts = slashed.split("/").filter((part) => part.length > 0);
    const segments = parts.map((part) => parseSegment(part, kind, route));
    const catchallAt = segments.findIndex((segment) => segment.type === "catchall");
    if (catchallAt !== -1 && catchallAt !== segments.length - 1) {
      throw new InvalidNameValueError(kind, route);
    }
    const canonical = segments.length === 0 ? "/" : `/${segments.map(canonicalSegment).join("/")}`;
    return { raw: route, canonical, segments };
  }
  canonicalize(route, kind = "http_route") {
    return this.parse(route, kind).canonical;
  }
};
function parseSegment(part, kind, route) {
  if (part === "*")
    return { type: "wildcard" };
  const optionalCatchall = OPTIONAL_CATCHALL.exec(part);
  if (optionalCatchall?.[1])
    return { type: "catchall", name: optionalCatchall[1], optional: true };
  const catchall = REQUIRED_CATCHALL.exec(part);
  if (catchall?.[1])
    return { type: "catchall", name: catchall[1], optional: false };
  const bracket = BRACKET_PARAM.exec(part);
  if (bracket?.[1])
    return { type: "param", name: bracket[1], optional: false };
  const colon = COLON_PARAM.exec(part);
  if (colon?.[1])
    return { type: "param", name: colon[1], optional: colon[2] === "?" };
  const brace = BRACE_PARAM.exec(part);
  if (brace?.[1])
    return { type: "param", name: brace[1], optional: brace[2] === "?" };
  if (/[\[\]{}:*]/.test(part))
    throw new InvalidNameValueError(kind, route);
  return { type: "static", value: part.toLowerCase() };
}
function canonicalSegment(segment) {
  switch (segment.type) {
    case "static":
      return segment.value;
    case "param":
      return segment.optional ? `:${segment.name}?` : `:${segment.name}`;
    case "wildcard":
      return "*";
    case "catchall":
      return segment.optional ? `[[...${segment.name}]]` : `[...${segment.name}]`;
    default:
      return assertSegment(segment);
  }
}
function assertSegment(segment) {
  throw new Error(`Unknown route segment ${JSON.stringify(segment)}.`);
}

// ../../packages/db/dist/registry/relations-normalizer.js
var RELATION_FIELD_TO_EDGE_TYPE = {
  depends_on: "depends_on",
  implements: "implements",
  verifies: "verifies",
  consumes: "consumes_contract"
};
var RELATION_FIELDS = Object.keys(RELATION_FIELD_TO_EDGE_TYPE);
var RelationsNormalizer = class {
  normalize(fields) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      throw new InvalidRelationError("fields", "fields must be an object");
    }
    const edges = [];
    const next = {};
    for (const [key, value] of Object.entries(fields)) {
      if (!isRelationField(key)) {
        next[key] = value;
        continue;
      }
      for (const dst of relationTargets(key, value)) {
        edges.push({ field: key, type: RELATION_FIELD_TO_EDGE_TYPE[key], dst });
      }
    }
    return { fields: next, edges };
  }
};
function isRelationField(key) {
  return RELATION_FIELDS.includes(key);
}
function relationTargets(field, value) {
  if (typeof value === "string")
    return [requireId(field, value)];
  if (!Array.isArray(value))
    throw new InvalidRelationError(field, "expected a string or array");
  return value.map((entry, index) => {
    if (typeof entry === "string")
      return requireId(field, entry);
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const record = entry;
      const id = record["id"] ?? record["dst"] ?? record["node"];
      if (typeof id !== "string") {
        throw new InvalidRelationError(field, `entry ${String(index)} has no node id`);
      }
      return requireId(field, id);
    }
    throw new InvalidRelationError(field, `entry ${String(index)} is not a node id`);
  });
}
function requireId(field, value) {
  const id = value.trim();
  if (!id || /\s/.test(id))
    throw new InvalidRelationError(field, JSON.stringify(value));
  return id;
}

// ../../packages/db/dist/registry/state-schema.js
import { DatabaseSync as DatabaseSync8 } from "node:sqlite";

// ../../packages/db/dist/registry/canonicalize.js
var parser = new RouteSegmentParser();

// ../../packages/db/dist/registry/name-registry-service.js
var normalizer = new RelationsNormalizer();

// ../../packages/db/dist/holds/states.js
var HOLD_REASONS2 = [
  "user_pause",
  "requirement_change",
  "budget",
  "ccr",
  "governor"
];
var EDITOR_OVERLAP_HOLD_REASON = "editor_overlap";
var STORED_HOLD_REASONS = [...HOLD_REASONS2, EDITOR_OVERLAP_HOLD_REASON];

// ../../packages/db/dist/lifecycles/states.js
var FEATURE_STATES2 = [
  { state: "PLANNED", terminal: false },
  { state: "JIT_READY", terminal: false },
  { state: "IN_WAVE", terminal: false },
  { state: "LEAVES_MERGED", terminal: false },
  { state: "WIRED", terminal: false },
  { state: "JOURNEY_PASSED", terminal: false },
  { state: "QUEUED_FOR_MERGE", terminal: false },
  { state: "MERGED", terminal: false },
  { state: "DONE", terminal: true },
  { state: "BLOCKED", terminal: false },
  { state: "REOPENED", terminal: false },
  { state: "DEFERRED", terminal: false },
  { state: "ABANDONED", terminal: true }
];
var PROJECT_STATES2 = [
  "DISCOVERY",
  "SPEC_COMPLETE",
  "UPFRONT_DOCS",
  "PREVIEW",
  "PHASE0",
  "WAVES",
  "COMPLETION",
  "READY_TO_LAND",
  "LANDED",
  "SHIPPING"
];
var TASK_SETTLED_STATES = ["MERGED_TO_FEATURE", "CANCELLED", "SUPERSEDED"];
var REQUIREMENT_KINDS_FOR_DONE = ["spec_item", "edge_case", "rule"];
var FEATURE_STATE_NAMES = FEATURE_STATES2.map((row) => row.state);
var featureStateSet = new Set(FEATURE_STATE_NAMES);
var projectStateSet = new Set(PROJECT_STATES2);

// ../../packages/db/dist/lifecycles/done.js
var SETTLED = new Set(TASK_SETTLED_STATES);
var REQUIREMENT_KINDS = new Set(REQUIREMENT_KINDS_FOR_DONE);

// ../../packages/db/dist/ledger/database.js
import { DatabaseSync as DatabaseSync9 } from "node:sqlite";

// ../../packages/db/dist/ledger/budget-ledger-repo.js
import { DatabaseSync as DatabaseSync11 } from "node:sqlite";

// ../../packages/db/dist/ledger/sql-port.js
import { DatabaseSync as DatabaseSync10 } from "node:sqlite";

// ../../packages/db/dist/grants/session.js
import { constants as constants2, DatabaseSync as DatabaseSync12 } from "node:sqlite";

// ../../packages/db/dist/write-queue/coordinator-write-queue.js
var OPERATIONS_RETENTION_MS = 30 * 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/outbox/consumers.js
var DEFAULT_EVENT_CONSUMERS = {
  TaskAccepted: ["scheduler", "exporter", "ui_projection"],
  TaskHoldPlaced: ["scheduler", "exporter", "ui_projection"],
  FeatureCompleted: ["scheduler", "exporter", "broker", "ui_projection"],
  RevisionPublished: ["exporter", "broker", "ui_projection"],
  BudgetThresholdCrossed: ["scheduler", "broker", "exporter", "ui_projection"],
  InboxItemCreated: ["broker", "exporter", "ui_projection"],
  ShipRunUpdated: ["exporter", "broker", "ui_projection"],
  ContractChanged: ["scheduler", "exporter", "ui_projection"],
  DependencyReady: ["scheduler", "exporter", "ui_projection"],
  CombinationAuditStarted: ["scheduler", "exporter", "broker", "ui_projection"],
  AuditChunkCompleted: ["scheduler", "exporter", "broker", "ui_projection"],
  FindingConfirmed: ["scheduler", "exporter", "broker", "ui_projection"],
  CombinationPlanValidated: ["scheduler", "exporter", "broker", "ui_projection"],
  CombinationTaskStarted: ["scheduler", "exporter", "broker", "ui_projection"],
  CombinationTaskCompleted: ["scheduler", "exporter", "broker", "ui_projection"],
  WaveProofGatePassed: ["scheduler", "exporter", "broker", "ui_projection"],
  CombinationHandoffExported: ["scheduler", "exporter", "broker", "ui_projection"],
  CombinationRunCertified: ["scheduler", "exporter", "broker", "ui_projection"]
};
var ROUTED_OUTBOX_EVENT_TYPES = Object.keys(DEFAULT_EVENT_CONSUMERS);

// ../../packages/db/dist/outbox/replay-rules.js
var DEFAULT_OUTBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1e3;

// ../../packages/db/dist/read-models/types.js
var REQUIREMENT_STATUSES = [
  "uncovered",
  "pending",
  "passing",
  "failing",
  "waived"
];

// ../../packages/db/dist/read-models/values.js
var STATUS_NAMES = new Set(REQUIREMENT_STATUSES);

// ../../packages/db/dist/read-models/sql.js
import { constants as constants3, DatabaseSync as DatabaseSync13 } from "node:sqlite";
var WRITE_ACTIONS = /* @__PURE__ */ new Set([
  constants3.SQLITE_INSERT,
  constants3.SQLITE_UPDATE,
  constants3.SQLITE_DELETE
]);

// ../../packages/db/dist/cas/layout.js
var CAS_GRACE_MS = 7 * 24 * 60 * 60 * 1e3;
var CAS_TMP_MAX_AGE_MS = 60 * 60 * 1e3;

// ../../packages/db/dist/artifacts/constants.js
var SEEKABLE_TEXT_THRESHOLD_BYTES = 1024 * 1024;
var SEEKABLE_FRAME_BYTES = 1024 * 1024;
var DEFAULT_STORAGE_CAP_BYTES = 10 * 1024 * 1024 * 1024;
var DIAGNOSTIC_RETENTION_MS = 14 * 24 * 60 * 60 * 1e3;
var EPHEMERAL_RETENTION_MS = 3 * 24 * 60 * 60 * 1e3;
var DEFAULT_SEARCH_BYTE_BUDGET = 16 * 1024 * 1024;
var MAX_ASSEMBLED_LINE_BYTES = 8 * 1024 * 1024;
var MAX_FRAME_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;

// ../../packages/db/dist/secret-purge/sqlite-util.js
import { DatabaseSync as DatabaseSync14 } from "node:sqlite";

// ../../packages/db/dist/secret-purge/engine.js
import { DatabaseSync as DatabaseSync16 } from "node:sqlite";

// ../../packages/db/dist/secret-purge/scrub-files.js
import { DatabaseSync as DatabaseSync15 } from "node:sqlite";

// ../../packages/git-engine/dist/worktrees/git-ops.js
var WINDOWS_LOCK_RETRY_DELAYS_MS = Object.freeze([50, 100, 200, 400, 800]);

// ../../packages/brownfield/dist/l0-scan/git-exec.js
function splitNul(stdout) {
  const trimmed = stdout.endsWith("\0") ? stdout.slice(0, -1) : stdout;
  if (!trimmed)
    return [];
  return trimmed.split("\0").filter(Boolean);
}
var cachedBinary;
function resolveHermeticGitBinary() {
  if (cachedBinary)
    return cachedBinary;
  const packageRoot = path9.resolve(path9.dirname(fileURLToPath3(__efAt("../../../packages/brownfield/dist/l0-scan/git-exec.js"))), "../..");
  const script = [
    'import { resolveGitBinary } from "@ef-harness/git-engine";',
    "const resolved = await resolveGitBinary();",
    "process.stdout.write(resolved.gitPath);"
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: packageRoot,
    encoding: "utf8",
    windowsHide: true,
    env: scrubGitEnv(process.env)
  });
  const gitPath = (result.stdout ?? "").trim();
  if (result.status !== 0 || gitPath.length === 0) {
    const detail = (result.stderr ?? "").trim();
    throw new Error(detail.length > 0 ? detail : "hermetic MinGit binary was not resolved");
  }
  cachedBinary = gitPath;
  return gitPath;
}
function createNodeGitRunner() {
  return {
    run(args, cwd) {
      const binary = resolveHermeticGitBinary();
      const result = spawnSync(binary, [...args], {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        env: scrubGitEnv(process.env)
      });
      return {
        exitCode: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: (result.stderr ?? "").replace(/\0/g, "")
      };
    }
  };
}
function gitOk2(runner, cwd, args) {
  const result = runner.run(args, cwd);
  if (result.exitCode !== 0)
    return null;
  return result.stdout.trimEnd();
}
function createMinGitRepoInspector(runner = createNodeGitRunner()) {
  return {
    runner,
    isGitRepo(root) {
      return gitOk2(runner, root, ["rev-parse", "--git-dir"]) !== null;
    },
    headSha(root) {
      return gitOk2(runner, root, ["rev-parse", "HEAD"]);
    },
    lsFiles(root) {
      const out = gitOk2(runner, root, ["ls-files", "-z", "--cached", "--exclude-standard"]);
      if (!out)
        return [];
      return splitNul(out);
    },
    lsOthers(root) {
      const out = gitOk2(runner, root, ["ls-files", "-z", "--others", "--exclude-standard"]);
      if (!out)
        return [];
      return splitNul(out);
    },
    logLastCommitForFile(root, file) {
      return gitOk2(runner, root, ["log", "-1", "--format=%cI", "--", file]);
    },
    statusPaths(root) {
      const out = gitOk2(runner, root, ["status", "--porcelain"]);
      if (out === null)
        return [];
      const paths = [];
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim())
          continue;
        const rel = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
        if (rel)
          paths.push(rel);
      }
      return paths;
    }
  };
}

// ../../packages/brownfield/dist/l0-scan/git-churn-hotspot-analyzer.js
function numstatLimit() {
  return process.env.EF_L0_FAST_CHURN === "1" ? 50 : 300;
}
function parseNumstat(stdout) {
  const counts = /* @__PURE__ */ new Map();
  const lines = stdout.split(/\r?\n/);
  let pendingCommit = true;
  for (const line of lines) {
    if (line.startsWith("commit ")) {
      pendingCommit = true;
      continue;
    }
    if (!line.trim())
      continue;
    const parts = line.split("	");
    if (parts.length < 3) {
      if (pendingCommit && !/^\d+\t\d+\t/.test(line))
        pendingCommit = false;
      continue;
    }
    const path17 = parts[2]?.trim();
    if (!path17 || path17 === "/dev/null")
      continue;
    counts.set(path17, (counts.get(path17) ?? 0) + 1);
    pendingCommit = false;
  }
  return counts;
}
function parseCoChange(stdout) {
  const pairCounts = /* @__PURE__ */ new Map();
  const filesInCommit = [];
  const flush = () => {
    if (filesInCommit.length < 2) {
      filesInCommit.length = 0;
      return;
    }
    const unique = [...new Set(filesInCommit)].sort();
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        const key = `${unique[i]}\0${unique[j]}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
    filesInCommit.length = 0;
  };
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("commit ")) {
      flush();
      continue;
    }
    const parts = line.split("	");
    if (parts.length >= 3 && parts[2]) {
      const p = parts[2].trim();
      if (p && p !== "/dev/null")
        filesInCommit.push(p);
    }
  }
  flush();
  return [...pairCounts.entries()].map(([key, togetherCommits]) => {
    const [a, b] = key.split("\0");
    return { a, b, togetherCommits };
  }).filter((p) => p.togetherCommits >= 2).sort((x, y) => y.togetherCommits - x.togetherCommits).slice(0, 20);
}
var GitChurnHotspotAnalyzer = class {
  git;
  constructor(git) {
    this.git = git;
  }
  analyze(root, isGit) {
    if (!isGit) {
      return {
        churnAvailable: false,
        hotspotFiles: [],
        coChangePairs: [],
        recentCommitStyles: [],
        branchNameSamples: []
      };
    }
    const head = this.git.headSha(root);
    if (!head) {
      return {
        churnAvailable: false,
        hotspotFiles: [],
        coChangePairs: [],
        recentCommitStyles: [],
        branchNameSamples: []
      };
    }
    const count2 = gitOk2(this.git.runner, root, ["rev-list", "--count", "HEAD"]);
    if (count2 === "0" || count2 === "1") {
      return {
        churnAvailable: false,
        hotspotFiles: [],
        coChangePairs: [],
        recentCommitStyles: [],
        branchNameSamples: []
      };
    }
    const numstat = gitOk2(this.git.runner, root, [
      "log",
      `--numstat`,
      `-n`,
      String(numstatLimit()),
      "--no-merges",
      "--since=90.days.ago",
      "--format=commit %H"
    ]);
    if (!numstat) {
      return {
        churnAvailable: false,
        hotspotFiles: [],
        coChangePairs: [],
        recentCommitStyles: [],
        branchNameSamples: []
      };
    }
    const counts = parseNumstat(numstat);
    const hotspotFiles = [...counts.entries()].map(([path17, changeCount3]) => ({ path: path17, changeCount: changeCount3 })).sort((a, b) => b.changeCount - a.changeCount).slice(0, 25);
    const coChangePairs = parseCoChange(numstat);
    const subjects = gitOk2(this.git.runner, root, ["log", "-n", "20", "--no-merges", "--format=%s"]);
    const recentCommitStyles = subjects ? subjects.split(/\r?\n/).filter(Boolean) : [];
    const branches = gitOk2(this.git.runner, root, ["for-each-ref", "--format=%(refname:short)", "refs/heads/", "-n", "15"]);
    const branchNameSamples = branches ? branches.split(/\r?\n/).filter(Boolean) : [];
    return {
      churnAvailable: true,
      hotspotFiles,
      coChangePairs,
      recentCommitStyles,
      branchNameSamples
    };
  }
};

// ../../packages/brownfield/dist/l0-scan/monorepo-workspace-picker.js
import fs13 from "node:fs";
import path10 from "node:path";
function readText2(root, rel) {
  try {
    return fs13.readFileSync(path10.join(root, rel), "utf8");
  } catch {
    return null;
  }
}
function parseJson2(text2) {
  try {
    return JSON.parse(text2);
  } catch {
    return null;
  }
}
function globPackagesFromYaml(text2) {
  const paths = [];
  const match = text2.match(/packages:\s*\n((?:\s+-\s+.+\n?)+)/);
  if (!match?.[1])
    return paths;
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^\s*-\s+['"]?([^'"]+)['"]?\s*$/.exec(line);
    if (item?.[1])
      paths.push(item[1]);
  }
  return paths;
}
function resolveWorkspaceGlobs(root, globs) {
  const packages = [];
  const seen = /* @__PURE__ */ new Set();
  const addPackageAt = (relDir) => {
    const rel = relDir.replaceAll("\\", "/");
    if (seen.has(rel))
      return;
    const pkgPath = path10.join(root, rel, "package.json");
    if (!fs13.existsSync(pkgPath))
      return;
    const json = parseJson2(fs13.readFileSync(pkgPath, "utf8"));
    if (!json?.name)
      return;
    seen.add(rel);
    packages.push({
      name: json.name,
      path: rel,
      private: json.private === true
    });
  };
  for (const pattern of globs) {
    const normalized = pattern.replaceAll("\\", "/");
    if (normalized.endsWith("/*")) {
      const parent = normalized.slice(0, -2);
      const fullParent = path10.join(root, parent);
      if (!fs13.existsSync(fullParent))
        continue;
      for (const entry of fs13.readdirSync(fullParent, { withFileTypes: true })) {
        if (!entry.isDirectory())
          continue;
        addPackageAt(path10.posix.join(parent, entry.name));
      }
      continue;
    }
    addPackageAt(normalized);
  }
  return packages;
}
function computeInternalEdges(root, packages) {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const edges = [];
  for (const pkg of packages) {
    const text2 = readText2(root, path10.posix.join(pkg.path, "package.json"));
    if (!text2)
      continue;
    const json = parseJson2(text2);
    if (!json?.dependencies)
      continue;
    for (const [dep, spec] of Object.entries(json.dependencies)) {
      if (!byName.has(dep))
        continue;
      if (spec.startsWith("workspace:") || spec === "*" || spec.startsWith("link:")) {
        edges.push({ from: pkg.name, to: dep });
      }
    }
  }
  return edges;
}
var MonorepoWorkspacePicker = class {
  detect(root, filePaths) {
    const set = new Set(filePaths);
    let tool = "none";
    let globs = [];
    if (set.has("pnpm-workspace.yaml")) {
      tool = "pnpm";
      const text2 = readText2(root, "pnpm-workspace.yaml");
      if (text2)
        globs = globPackagesFromYaml(text2);
    } else if (set.has("package.json")) {
      const rootPkg = readText2(root, "package.json");
      const json = rootPkg ? parseJson2(rootPkg) : null;
      const ws = json?.workspaces;
      if (Array.isArray(ws)) {
        tool = "npm";
        globs = ws;
      } else if (ws && Array.isArray(ws.packages)) {
        tool = "yarn";
        globs = ws.packages;
      }
    }
    if (set.has("turbo.json") && tool === "none")
      tool = "turbo";
    if (set.has("nx.json") && tool === "none")
      tool = "nx";
    if (set.has("Cargo.toml")) {
      const cargo = readText2(root, "Cargo.toml");
      if (cargo?.includes("[workspace]"))
        tool = "cargo";
    }
    const packages = globs.length > 0 ? resolveWorkspaceGlobs(root, globs) : [];
    const edges = computeInternalEdges(root, packages);
    return {
      isMonorepo: packages.length > 1,
      tool,
      packages,
      internalEdges: edges
    };
  }
  buildScopePicker(facts, selected) {
    if (!facts.isMonorepo)
      return [];
    const depMap = /* @__PURE__ */ new Map();
    for (const edge of facts.internalEdges) {
      const set = depMap.get(edge.from) ?? /* @__PURE__ */ new Set();
      set.add(edge.to);
      depMap.set(edge.from, set);
    }
    const targets = selected.length > 0 ? selected : facts.packages.map((p) => p.name);
    return targets.flatMap((name) => {
      const pkg = facts.packages.find((p) => p.name === name);
      if (!pkg)
        return [];
      const deps = [...depMap.get(name) ?? []].filter((d) => !targets.includes(d));
      return [
        {
          packageName: pkg.name,
          packagePath: pkg.path,
          includedReadOnlyDeps: deps
        }
      ];
    });
  }
};

// ../../packages/brownfield/dist/l0-scan/knowledge-graph-port.js
var InMemoryKnowledgeGraphRepo = class {
  nodes = /* @__PURE__ */ new Map();
  upsertObservedNode(input2) {
    this.nodes.set(input2.id, input2);
  }
  listObserved() {
    return [...this.nodes.values()];
  }
};
var InMemoryStateMetaStore = class {
  data = /* @__PURE__ */ new Map();
  get(key) {
    return this.data.get(key) ?? null;
  }
  set(key, value) {
    this.data.set(key, value);
  }
};

// ../../packages/brownfield/dist/l0-scan/observed-repo-facts-persister.js
var META_HASH = "l0_snapshot_hash";
var META_HEAD = "l0_snapshot_head_sha";
var META_CACHE = "l0_snapshot_cache_json";
var ObservedRepoFactsPersister = class {
  graph;
  meta;
  constructor(graph, meta) {
    this.graph = graph;
    this.meta = meta;
  }
  computeSnapshotHash(headSha, dirtyMtimes) {
    const dirty = dirtyMtimes.slice().sort((a, b) => a - b).join(",");
    return `${headSha ?? "no-head"}|${dirty}`;
  }
  rememberedHeadSha() {
    return this.meta.get(META_HEAD);
  }
  tryFastLoad(headSha, dirtyMtimes) {
    const hash = this.computeSnapshotHash(headSha, dirtyMtimes);
    return this.loadCached(hash);
  }
  loadCached(hash) {
    const storedHash = this.meta.get(META_HASH);
    if (storedHash !== hash)
      return null;
    const raw = this.meta.get(META_CACHE);
    if (!raw)
      return null;
    try {
      const cache = JSON.parse(raw);
      return cache.result;
    } catch {
      return null;
    }
  }
  saveCache(hash, result) {
    const entry = {
      l0SnapshotHash: hash,
      savedAtMs: Date.now(),
      result
    };
    this.meta.set(META_HASH, hash);
    if (result.headSha)
      this.meta.set(META_HEAD, result.headSha);
    this.meta.set(META_CACHE, JSON.stringify(entry));
  }
  persistObservedFacts(result) {
    this.graph.upsertObservedNode({
      id: "brownfield:l0:stack",
      kind: "research_fact",
      title: "L0 stack detection",
      text: result.stack.frameworks.frameworks.join(", ") || "unknown",
      fields: { basis: "observed", stack: result.stack }
    });
    this.graph.upsertObservedNode({
      id: "brownfield:l0:monorepo",
      kind: "research_fact",
      title: "L0 monorepo layout",
      text: result.monorepo.isMonorepo ? result.monorepo.tool : "single-package",
      fields: { basis: "observed", monorepo: result.monorepo }
    });
    this.graph.upsertObservedNode({
      id: "brownfield:l0:churn",
      kind: "research_fact",
      title: "L0 git churn hotspots",
      text: result.churn.churnAvailable ? `${result.churn.hotspotFiles.length} hotspots` : "unavailable",
      fields: { basis: "observed", churn: result.churn }
    });
    this.graph.upsertObservedNode({
      id: "brownfield:l0:docs",
      kind: "research_fact",
      title: "L0 documentation inventory",
      text: `${result.docs.length} docs`,
      fields: { basis: "observed", docs: result.docs }
    });
    const primary = result.monorepo.packages[0]?.name ?? pathLabel(result.repoRoot);
    this.graph.upsertObservedNode({
      id: "brownfield:l0:component",
      kind: "component",
      title: "L0 primary component",
      text: primary,
      fields: { basis: "observed", role: "component" }
    });
  }
};
function pathLabel(repoRoot) {
  const parts = repoRoot.split(/[\\/]/);
  return parts[parts.length - 1] ?? repoRoot;
}

// ../../packages/brownfield/dist/l0-scan/sensitive.js
import path11 from "node:path";
var SENSITIVE_BASENAMES = /* @__PURE__ */ new Set([
  ".env",
  ".env.local",
  ".env.production",
  "id_rsa",
  "credentials.json"
]);
var SENSITIVE_SUFFIXES = [".pem", ".key"];
function isSensitivePath(relPath) {
  const normalized = relPath.replaceAll("\\", "/");
  const base = path11.posix.basename(normalized);
  if (SENSITIVE_BASENAMES.has(base))
    return true;
  if (base.startsWith("secrets."))
    return true;
  for (const suffix of SENSITIVE_SUFFIXES) {
    if (base.endsWith(suffix))
      return true;
  }
  return false;
}
var SafetyScanner = class {
  shouldSkipRead(relPath) {
    return isSensitivePath(relPath);
  }
};

// ../../packages/brownfield/dist/l0-scan/stack-and-framework-detector.js
import fs14 from "node:fs";
import path12 from "node:path";
var ENV_SCAN_MAX_FILE_BYTES = 512 * 1024;
var ENV_SCAN_DEADLINE_MS = 3e3;
function readText3(root, rel) {
  try {
    return fs14.readFileSync(path12.join(root, rel), "utf8");
  } catch {
    return null;
  }
}
function parseJson3(text2) {
  try {
    return JSON.parse(text2);
  } catch {
    return null;
  }
}
function languageStats(files) {
  const map = /* @__PURE__ */ new Map();
  for (const file of files) {
    if (file.isBinary)
      continue;
    const cur = map.get(file.language) ?? { language: file.language, files: 0, bytes: 0 };
    map.set(file.language, {
      language: file.language,
      files: cur.files + 1,
      bytes: cur.bytes + file.bytes
    });
  }
  return [...map.values()].sort((a, b) => b.bytes - a.bytes);
}
function detectPackageManagers(filePaths) {
  const hints = [];
  const add = (id, evidence) => {
    const index = hints.findIndex((h) => h.id === id);
    if (index >= 0) {
      const prev = hints[index];
      hints[index] = { id: prev.id, evidence: [...prev.evidence, evidence] };
    } else {
      hints.push({ id, evidence: [evidence] });
    }
  };
  if (filePaths.has("pnpm-lock.yaml"))
    add("pnpm", "pnpm-lock.yaml");
  if (filePaths.has("pnpm-workspace.yaml"))
    add("pnpm", "pnpm-workspace.yaml");
  if (filePaths.has("package-lock.json"))
    add("npm", "package-lock.json");
  if (filePaths.has("yarn.lock"))
    add("yarn", "yarn.lock");
  if (filePaths.has("bun.lockb"))
    add("bun", "bun.lockb");
  if (filePaths.has("pyproject.toml"))
    add("uv", "pyproject.toml");
  if (filePaths.has("poetry.lock"))
    add("poetry", "poetry.lock");
  if (filePaths.has("requirements.txt"))
    add("pip", "requirements.txt");
  if (filePaths.has("Cargo.toml"))
    add("cargo", "Cargo.toml");
  if (filePaths.has("go.mod"))
    add("go", "go.mod");
  return hints;
}
function detectFrameworks(root, filePaths, deps) {
  const frameworks = [];
  const uiKits = [];
  const orm = [];
  const testRunners = [];
  const addDep = (name, bucket) => {
    if (deps.has(name))
      bucket.push(name);
  };
  addDep("next", frameworks);
  addDep("react", frameworks);
  addDep("vite", frameworks);
  addDep("@angular/core", frameworks);
  addDep("express", frameworks);
  addDep("fastify", frameworks);
  addDep("hono", frameworks);
  addDep("@nestjs/core", frameworks);
  addDep("fastapi", frameworks);
  addDep("tailwindcss", uiKits);
  addDep("@mui/material", uiKits);
  addDep("@chakra-ui/react", uiKits);
  if (filePaths.has("components.json"))
    uiKits.push("shadcn/ui");
  addDep("@prisma/client", orm);
  addDep("prisma", orm);
  addDep("drizzle-orm", orm);
  addDep("typeorm", orm);
  addDep("knex", orm);
  addDep("sqlalchemy", orm);
  addDep("vitest", testRunners);
  addDep("jest", testRunners);
  addDep("pytest", testRunners);
  addDep("@playwright/test", testRunners);
  addDep("cypress", testRunners);
  let nextjsRouter;
  const hasApp = filePaths.has("app") || [...filePaths].some((p) => p.startsWith("app/"));
  const hasPages = filePaths.has("pages") || [...filePaths].some((p) => p.startsWith("pages/"));
  if (deps.has("next")) {
    if (hasApp && hasPages)
      nextjsRouter = "hybrid_app_and_pages";
    else if (hasApp)
      nextjsRouter = "app";
    else if (hasPages)
      nextjsRouter = "pages";
  }
  if (!deps.size) {
    const pkg = readText3(root, "package.json");
    if (pkg) {
      const json = parseJson3(pkg);
      if (json) {
        for (const key of Object.keys(json.dependencies ?? {}))
          deps.add(key);
        for (const key of Object.keys(json.devDependencies ?? {}))
          deps.add(key);
      }
    }
  }
  const facts = { frameworks, uiKits, orm, testRunners };
  if (nextjsRouter)
    return { ...facts, nextjsRouter };
  return facts;
}
function collectDeps(root, packageJsonPaths) {
  const deps = /* @__PURE__ */ new Set();
  for (const rel of packageJsonPaths) {
    const text2 = readText3(root, rel);
    if (!text2)
      continue;
    const json = parseJson3(text2);
    if (!json)
      continue;
    for (const key of Object.keys(json.dependencies ?? {}))
      deps.add(key);
    for (const key of Object.keys(json.devDependencies ?? {}))
      deps.add(key);
  }
  return deps;
}
function parseEnvExample(text2, source) {
  const vars = [];
  for (const line of text2.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#"))
      continue;
    const eq = trimmed.indexOf("=");
    const name = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim();
    if (name)
      vars.push({ name, source });
  }
  return vars;
}
function parseWorkflowYaml(text2) {
  const jobs = [];
  const nodeVersions = [];
  let runsOnUbuntu = false;
  const jobMatches = text2.matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*$/gm);
  for (const match of jobMatches)
    jobs.push(match[1] ?? "");
  if (/ubuntu-latest/i.test(text2))
    runsOnUbuntu = true;
  const nodeMatches = text2.matchAll(/node-version:\s*['"]?([^\s'"]+)/gi);
  for (const match of nodeMatches)
    nodeVersions.push(match[1] ?? "");
  return { path: "", jobs, nodeVersions, runsOnUbuntu };
}
var StackAndFrameworkDetector = class {
  detect(root, files) {
    const relSet = new Set(files.map((f) => f.path));
    const packageJsonPaths = files.filter((f) => f.path.endsWith("package.json")).map((f) => f.path);
    const deps = collectDeps(root, packageJsonPaths);
    const scripts = [];
    for (const rel of packageJsonPaths) {
      const text2 = readText3(root, rel);
      if (!text2)
        continue;
      const json = parseJson3(text2);
      if (json?.scripts)
        scripts.push({ path: rel, scripts: json.scripts });
    }
    const ciWorkflows = [];
    for (const file of files) {
      if (!file.path.startsWith(".github/workflows/") || !file.path.endsWith(".yml"))
        continue;
      const text2 = readText3(root, file.path);
      if (!text2)
        continue;
      const parsed = parseWorkflowYaml(text2);
      ciWorkflows.push({ ...parsed, path: file.path });
    }
    const schemaLocations = [];
    for (const file of files) {
      if (file.path.endsWith("schema.prisma"))
        schemaLocations.push({ kind: "prisma", path: file.path });
      if (file.path.includes("drizzle/") && file.path.endsWith(".ts")) {
        schemaLocations.push({ kind: "drizzle", path: file.path });
      }
      if (file.path.includes("migrations/") && file.path.endsWith(".sql")) {
        schemaLocations.push({ kind: "sql_migrations", path: file.path });
      }
      if (file.path.includes("schema/") && file.path.endsWith(".sql")) {
        schemaLocations.push({ kind: "sql_migrations", path: file.path });
      }
      if (file.path.endsWith("openapi.yaml") || file.path.endsWith("openapi.json")) {
        schemaLocations.push({ kind: "openapi", path: file.path });
      }
    }
    const envContract = [];
    for (const name of [".env.example", ".env.sample"]) {
      if (!relSet.has(name))
        continue;
      const text2 = readText3(root, name);
      if (text2)
        envContract.push(...parseEnvExample(text2, name));
    }
    const seenEnv = new Set(envContract.map((v) => v.name));
    const envDeadline = performance.now() + ENV_SCAN_DEADLINE_MS;
    for (const file of files) {
      if (performance.now() > envDeadline)
        break;
      if (file.isBinary || file.bytes > ENV_SCAN_MAX_FILE_BYTES || !/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file.path))
        continue;
      const text2 = readText3(root, file.path);
      if (!text2)
        continue;
      for (const match of text2.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
        const varName = match[1];
        if (varName && !seenEnv.has(varName)) {
          seenEnv.add(varName);
          envContract.push({ name: varName, source: "source_ref" });
        }
      }
    }
    const dockerfiles = files.filter((f) => f.path === "Dockerfile" || f.path.startsWith("docker-compose")).map((f) => f.path);
    const ciLinuxCaseSensitive = ciWorkflows.some((w) => w.runsOnUbuntu);
    return {
      languages: languageStats(files),
      packageManagers: detectPackageManagers(relSet),
      frameworks: detectFrameworks(root, relSet, deps),
      scripts,
      ciWorkflows,
      schemaLocations,
      envContract,
      dockerfiles,
      ciLinuxCaseSensitive
    };
  }
};

// ../../packages/brownfield/dist/l0-scan/tree-walker.js
import fs15 from "node:fs";
import path13 from "node:path";

// ../../packages/brownfield/dist/l0-scan/language.js
var EXT_TO_LANGUAGE = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".go": "Go",
  ".rs": "Rust",
  ".sql": "SQL",
  ".css": "CSS",
  ".scss": "CSS",
  ".md": "Markdown",
  ".json": "JSON",
  ".yaml": "YAML",
  ".yml": "YAML",
  ".html": "HTML",
  ".vue": "Vue",
  ".svelte": "Svelte"
};
function languageForPath(relPath) {
  const dot = relPath.lastIndexOf(".");
  if (dot < 0)
    return "Other";
  const ext = relPath.slice(dot).toLowerCase();
  return EXT_TO_LANGUAGE[ext] ?? "Other";
}
function shouldSkipPath(relPath) {
  const parts = relPath.replaceAll("\\", "/").split("/");
  return parts.some((segment) => ALWAYS_SKIP.has(segment));
}
var ALWAYS_SKIP = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "vendor",
  "__pycache__",
  "target",
  // Build outputs, caches and tool folders: never source the architecture is read from.
  "out",
  "coverage",
  ".turbo",
  ".cache",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "venv",
  ".parcel-cache"
]);

// ../../packages/brownfield/dist/l0-scan/tree-walker.js
var TEXT_PROBE_BYTES = 8192;
var MAX_WALKED_FILES = 2e4;
var PROBE_BUDGET_MS = 3e3;
var WALK_DEADLINE_MS = 1e4;
function isNestedRepo(fullDir) {
  return fs15.existsSync(path13.join(fullDir, ".git"));
}
var BINARY_EXTENSIONS = new Set(".png .jpg .jpeg .gif .webp .ico .bmp .pdf .zip .gz .7z .rar .tar .exe .dll .so .dylib .node .bin .dat .mp3 .mp4 .mov .avi .wav .woff .woff2 .ttf .otf .db .sqlite .class .jar .wasm .pyc".split(" "));
function isBinaryFile(fullPath) {
  let fd;
  try {
    fd = fs15.openSync(fullPath, "r");
    const buf = Buffer.alloc(Math.min(TEXT_PROBE_BYTES, fs15.fstatSync(fd).size || TEXT_PROBE_BYTES));
    const read = fs15.readSync(fd, buf, 0, buf.length, 0);
    for (let i = 0; i < read; i += 1) {
      if (buf[i] === 0)
        return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== void 0)
      fs15.closeSync(fd);
  }
}
function walkUntrackedNonGit(root, relDir, out, visitedInodes, budget) {
  const fullDir = path13.join(root, relDir);
  let entries;
  try {
    entries = fs15.readdirSync(fullDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_WALKED_FILES)
      return;
    if (performance.now() > budget.deadline) {
      budget.truncated = true;
      return;
    }
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (shouldSkipPath(rel))
      continue;
    const full = path13.join(root, rel);
    if (entry.isDirectory() && isNestedRepo(full))
      continue;
    if (entry.isSymbolicLink()) {
      let stat;
      try {
        stat = fs15.lstatSync(full);
      } catch {
        continue;
      }
      const key = `${stat.dev}:${stat.ino}`;
      if (visitedInodes.has(key))
        continue;
      visitedInodes.add(key);
      let target;
      try {
        target = fs15.statSync(full);
      } catch {
        continue;
      }
      if (target.isDirectory()) {
        walkUntrackedNonGit(root, rel, out, visitedInodes, budget);
      } else if (target.isFile()) {
        out.push(rel.replaceAll("\\", "/"));
      }
      continue;
    }
    if (entry.isDirectory()) {
      walkUntrackedNonGit(root, rel, out, visitedInodes, budget);
    } else if (entry.isFile()) {
      out.push(rel.replaceAll("\\", "/"));
    }
  }
}
function listRepoFiles(root, git, isGit, options = {}) {
  const relPaths = /* @__PURE__ */ new Set();
  const sensitiveSkipped = [];
  const started = performance.now();
  const budget = { deadline: started + (options.deadlineMs ?? WALK_DEADLINE_MS), truncated: false };
  if (isGit) {
    for (const p of git.lsFiles(root)) {
      if (!shouldSkipPath(p))
        relPaths.add(p);
    }
    for (const p of git.lsOthers(root)) {
      if (!shouldSkipPath(p))
        relPaths.add(p);
    }
  } else {
    const discovered = [];
    walkUntrackedNonGit(root, "", discovered, /* @__PURE__ */ new Set(), budget);
    for (const p of discovered)
      relPaths.add(p);
  }
  const files = [];
  const probeUntil = performance.now() + PROBE_BUDGET_MS;
  for (const rel of [...relPaths].sort()) {
    if (performance.now() > budget.deadline) {
      budget.truncated = true;
      break;
    }
    if (isSensitivePath(rel)) {
      sensitiveSkipped.push({ path: rel, ignoredByGit: false, skippedAsSensitive: true });
      continue;
    }
    const full = path13.join(root, rel);
    let stat;
    try {
      stat = fs15.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile())
      continue;
    const ext = path13.extname(rel).toLowerCase();
    const binary = performance.now() < probeUntil ? isBinaryFile(full) : BINARY_EXTENSIONS.has(ext);
    files.push({
      path: rel,
      bytes: stat.size,
      extension: ext,
      language: languageForPath(rel),
      tracked: isGit,
      isBinary: binary
    });
  }
  return { files, sensitiveSkipped, truncated: budget.truncated || relPaths.size > MAX_WALKED_FILES };
}

// ../../packages/brownfield/dist/l0-scan/brownfield-l0-repo-scanner.js
var BrownfieldL0RepoScanner = class {
  git;
  safety;
  stack = new StackAndFrameworkDetector();
  churn;
  monorepo = new MonorepoWorkspacePicker();
  persister;
  constructor(deps) {
    this.git = deps?.git ?? createMinGitRepoInspector();
    this.safety = deps?.safety ?? new SafetyScanner();
    this.churn = new GitChurnHotspotAnalyzer(this.git);
    this.persister = new ObservedRepoFactsPersister(deps?.graph ?? new InMemoryKnowledgeGraphRepo(), deps?.meta ?? new InMemoryStateMetaStore());
  }
  /**
   * Stores a result produced by collectL0Snapshot (run off the daemon's loop): the same cache and observed-fact writes
   * scan() does at its end, so a collected pass and a direct scan leave the same state behind.
   */
  persistCollected(collected) {
    const hash = this.persister.computeSnapshotHash(collected.result.headSha, collected.dirtyMtimes);
    this.persister.saveCache(hash, collected.result);
    this.persister.persistObservedFacts(collected.result);
  }
  scan(options) {
    const started = performance.now();
    const root = path14.resolve(options.repoRoot);
    if (options.useCache !== false && options.dirtyMtimes !== void 0) {
      const rememberedHead = this.persister.rememberedHeadSha();
      if (rememberedHead) {
        const cached = this.persister.tryFastLoad(rememberedHead, options.dirtyMtimes);
        if (cached) {
          return { ...cached, durationMs: performance.now() - started, scannedAtMs: cached.scannedAtMs };
        }
      }
    }
    const isGit = this.git.isGitRepo(root);
    const headSha = isGit ? this.git.headSha(root) : null;
    const dirtyMtimes = options.dirtyMtimes ?? collectDirtyMtimes(root, isGit, this.git);
    const hash = this.persister.computeSnapshotHash(headSha, dirtyMtimes);
    if (options.useCache !== false) {
      const cached = this.persister.loadCached(hash);
      if (cached) {
        const durationMs = performance.now() - started;
        return { ...cached, durationMs, scannedAtMs: cached.scannedAtMs };
      }
    }
    const walk2 = listRepoFiles(root, this.git, isGit);
    for (const rel of walk2.files.map((f) => f.path)) {
      if (this.safety.shouldSkipRead(rel)) {
      }
    }
    const filePaths = walk2.files.map((f) => f.path);
    const stack = this.stack.detect(root, walk2.files);
    const churn = this.churn.analyze(root, isGit);
    const monorepo = this.monorepo.detect(root, filePaths);
    const docs = inventoryDocs(root, walk2.files, this.git, isGit);
    const result = {
      repoRoot: root,
      scannedAtMs: Date.now(),
      durationMs: performance.now() - started,
      headSha,
      files: walk2.files,
      sensitiveSkipped: walk2.sensitiveSkipped,
      stack,
      churn,
      monorepo,
      docs,
      basis: "observed"
    };
    this.persister.saveCache(hash, result);
    this.persister.persistObservedFacts(result);
    return result;
  }
};
function collectDirtyMtimes(root, isGit, git) {
  if (!isGit)
    return [];
  const mtimes = [];
  for (const rel of git.statusPaths(root)) {
    const full = path14.join(root, rel);
    try {
      mtimes.push(fs16.statSync(full).mtimeMs);
    } catch {
    }
  }
  return mtimes;
}

// ../../packages/brownfield/dist/l0-scan/collect.js
import path15 from "node:path";
function collectL0Snapshot(root, options = {}) {
  const started = performance.now();
  const resolved = path15.resolve(root);
  const git = options.git ?? createMinGitRepoInspector();
  const isGit = git.isGitRepo(resolved);
  const headSha = isGit ? git.headSha(resolved) : null;
  const dirtyMtimes = collectDirtyMtimes(resolved, isGit, git);
  const walk2 = listRepoFiles(resolved, git, isGit, options.deadlineMs !== void 0 ? { deadlineMs: options.deadlineMs } : {});
  const filePaths = walk2.files.map((f) => f.path);
  const stack = new StackAndFrameworkDetector().detect(resolved, walk2.files);
  const churn = new GitChurnHotspotAnalyzer(git).analyze(resolved, isGit);
  const monorepo = new MonorepoWorkspacePicker().detect(resolved, filePaths);
  const docs = inventoryDocs(resolved, walk2.files, git, isGit);
  const result = {
    repoRoot: resolved,
    scannedAtMs: Date.now(),
    durationMs: performance.now() - started,
    headSha,
    files: walk2.files,
    sensitiveSkipped: walk2.sensitiveSkipped,
    stack,
    churn,
    monorepo,
    docs,
    basis: "observed"
  };
  return { result, dirtyMtimes, truncated: walk2.truncated === true };
}

// ../../packages/brownfield/dist/l0-scan/sqlite-observed-store.js
function openSqliteObservedFacts(options) {
  const stateDb = openProjectStateDb({ projectId: options.projectId, rootDir: options.rootDir });
  stateDb.writer.exec("INSERT OR IGNORE INTO node_kinds(kind, is_requirement) VALUES ('component', 0)");
  const repo = bindKnowledgeGraph(stateDb);
  return {
    graph: new SqliteObservedGraph(repo),
    meta: new SqliteMetaStore(stateDb),
    close() {
      repo.close();
      stateDb.close();
    }
  };
}
var SqliteMetaStore = class {
  stateDb;
  constructor(stateDb) {
    this.stateDb = stateDb;
  }
  get(key) {
    return this.stateDb.getMeta(key);
  }
  set(key, value) {
    this.stateDb.setMeta(key, value);
  }
};
var SqliteObservedGraph = class {
  repo;
  constructor(repo) {
    this.repo = repo;
  }
  upsertObservedNode(input2) {
    const fields = jsonFields(input2.fields);
    const current = this.repo.getNode(input2.id);
    if (!current) {
      this.repo.commitChangeSet({
        origin: "research",
        author: "brownfield",
        summary: `observe ${input2.id}`,
        nodes: [
          {
            op: "create",
            id: input2.id,
            kind: input2.kind,
            title: input2.title,
            text: input2.text,
            status: "active",
            fields
          }
        ]
      });
      return;
    }
    this.repo.commitChangeSet({
      origin: "research",
      author: "brownfield",
      summary: `refresh ${input2.id}`,
      nodes: [
        {
          op: "update",
          id: input2.id,
          class: "clarifying",
          title: input2.title,
          text: input2.text,
          fields
        }
      ]
    });
  }
  listObserved() {
    const rows = this.repo.connection.prepare(`SELECT id, kind, title, text, fields
           FROM nodes
          WHERE json_extract(fields, '$.basis') = 'observed'
          ORDER BY id`).all({});
    return rows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title),
      text: String(row.text),
      fields: parseFields(row.fields)
    }));
  }
};
function jsonFields(fields) {
  return JSON.parse(JSON.stringify(fields));
}
function parseFields(value) {
  if (typeof value !== "string")
    return {};
  const parsed = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return {};
  return parsed;
}

// ../../packages/brownfield/dist/l0-scan/scan-root.js
import os3 from "node:os";
import path16 from "node:path";
function isTooBroadToScan(root, home = os3.homedir()) {
  const resolved = path16.resolve(root);
  if (resolved === path16.parse(resolved).root)
    return true;
  const toHome = path16.relative(resolved, path16.resolve(home));
  return toHome === "" || !path16.isAbsolute(toHome) && toHome !== ".." && !toHome.startsWith(`..${path16.sep}`);
}

// ../../packages/brownfield/dist/l1-codemap/code-index-db.js
import { DatabaseSync as DatabaseSync17 } from "node:sqlite";

// dist/bootstrap/l0-scan-worker.js
var input = workerData;
try {
  const out = l0_scan_exports.collectL0Snapshot(input.root, { deadlineMs: input.deadlineMs });
  parentPort?.postMessage({ ok: true, out });
} catch (error) {
  parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
}

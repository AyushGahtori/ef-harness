import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WorktreeNotEmptyError } from "../tier-c-d-selector/errors.js";
import { defaultAttemptFolderAcl, type AttemptAclState, type AttemptFolderAclPort, type WalkCounts } from "./acl-port.js";
import {
  AttemptFolderAclDriftError,
  AttemptFolderBusyError,
  AttemptFolderFillError,
  AttemptFolderLinkRefusedError,
  AttemptFolderLockedError,
} from "./errors.js";
import { attemptLayout, ensureAttemptRoot, sleep, type AttemptLayout } from "./layout.js";

/**
 * Prepare-then-fill for every folder that sandboxed work runs in:
 *   1. the app creates the attempt folder EMPTY, grants the capability ACE and labels the worktree and temp Low
 *      (Mandatory Integrity Control) while it is empty, so the labels and grants inherit to everything filled later,
 *   2. the app (never the sandboxed identity) fills it through `fill`, for example `git worktree add --detach`,
 *   3. the app marks the `.git` pointer and `node_modules` Medium, denies write and DELETE to the user SID, and
 *      creates `node_modules` BEFORE any install, so installs run by the app inherit the marks,
 *   4. the seal records fingerprints of `.git` and `node_modules`. Every acquire re-checks labels, marks and
 *      fingerprints and refuses a folder whose state changed. Only then is the `sealed` marker written.
 */

export type AttemptOutcome = "created" | "reused" | "repaired" | "adopted";

export interface CheckoutAttemptFolderRequest {
  /** App-owned root. Created with a sentinel when absent; refused when it exists without one. */
  readonly attemptRoot: string;
  readonly attemptId: string;
  /** App-side checkout into the EMPTY worktree. Must leave a `.git` pointer or directory behind. */
  readonly fill: (worktreePath: string) => Promise<void>;
  /** Defaults to the real Tier C broker on Windows and an explicit no-op elsewhere. */
  readonly acl?: AttemptFolderAclPort;
  /**
   * Explicit opt-in for a NON-empty folder that has no sealed record (or whose ACLs drifted). The tree is walked
   * and granted. The sealed marker is written only after the walk and all marks succeed. Off by default.
   */
  readonly adoptNonEmpty?: boolean;
}

export interface SealedAttemptFolder {
  readonly attemptId: string;
  readonly worktreePath: string;
  readonly tempPath: string;
  readonly markerPath: string;
  readonly aclEnforced: boolean;
  readonly capabilitySid: string | null;
  readonly outcome: AttemptOutcome;
  readonly walked: WalkCounts | null;
}

/** SHA-256 over the DACL SDDL, the label SDDL and (for the .git file) its bytes. Recorded at seal. */
export interface AttemptFingerprints {
  readonly gitPointer: string | null;
  readonly nodeModules: string | null;
}

export interface AttemptMarker {
  readonly v: 1;
  readonly attemptId: string;
  readonly state: "prepared" | "sealed";
  readonly enforced: boolean;
  readonly capabilitySid: string | null;
  /** Whether a .git pointer was expected when sealed (false for an adopted plain folder). */
  readonly gitPointer: boolean;
  /** Recorded at seal. Absent on markers written before the Low-integrity design; those never verify. */
  readonly fingerprints?: AttemptFingerprints | null;
  readonly updatedAt: string;
}

const STALE_LOCK_MS = 10 * 60 * 1000;
const LOCK_ATTEMPTS = 200;
const LOCK_RETRY_MS = 25;
const inProcessLocks = new Map<string, Promise<void>>();

/** Mandatory-label fragments the broker writes (see tier-c-broker.ps1). */
const LOW_LABEL = "(ML;OICI;NW;;;LW)";
const FILE_MEDIUM_LABEL = "(ML;;NW;;;ME)";
const DIR_MEDIUM_LABEL = "(ML;OICI;NW;;;ME)";

export async function checkoutAttemptFolder(request: CheckoutAttemptFolderRequest): Promise<SealedAttemptFolder> {
  const layout = attemptLayout(request.attemptRoot, request.attemptId);
  const acl = request.acl ?? defaultAttemptFolderAcl();
  await ensureAttemptRoot(layout.root);
  return withAttemptLock(layout, () => prepareLocked(layout, request, acl));
}

export interface DisposeAttemptFolderOptions {
  /** Release the user-SID deny marks first. Pass false only after releaseAttemptFolderMarks already ran. */
  readonly releaseMarks?: boolean;
}

/**
 * Removes the attempt folder, its temp folder, marker and lock. The user-SID deny marks are released first (unless the
 * caller already did), so the app can delete the protected .git and node_modules. Removal retries with bounded
 * backoff while a handle is still held, then fails with AttemptFolderLockedError naming the path.
 */
export function disposeAttemptFolder(
  layout: AttemptLayout,
  acl: AttemptFolderAclPort = defaultAttemptFolderAcl(),
  options: DisposeAttemptFolderOptions = {},
): void {
  if (options.releaseMarks !== false) releaseProtected(layout, acl);
  for (const target of [layout.worktreePath, layout.tempPath, layout.markerPath, layout.lockPath]) {
    removeTreeWithRetry(target);
  }
}

/** Releases the user-SID deny marks on an attempt worktree root, its .git pointer and node_modules, before removal. */
export function releaseAttemptFolderMarks(layout: Pick<AttemptLayout, "worktreePath">, acl: AttemptFolderAclPort = defaultAttemptFolderAcl()): void {
  releaseProtected(layout, acl);
}

const REMOVE_DELAYS_MS = [50, 100, 200, 400, 800, 1600];
const RETRYABLE_REMOVE_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);

/** Removes a tree, retrying with bounded backoff while a handle is still held. Throws AttemptFolderLockedError after that. */
export function removeTreeWithRetry(target: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!RETRYABLE_REMOVE_CODES.has(code)) throw error;
      if (attempt >= REMOVE_DELAYS_MS.length) throw new AttemptFolderLockedError(target, error);
      sleepSync(REMOVE_DELAYS_MS[attempt] ?? 0);
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Releases every user-SID deny mark this module places (worktree root, .git pointer, node_modules). */
function releaseProtected(layout: Pick<AttemptLayout, "worktreePath">, acl: AttemptFolderAclPort): void {
  if (!acl.enforced) return;
  const targets: Array<{ target: string; isDirectory: boolean }> = [];
  const pointer = safeGitPointerOf(layout.worktreePath);
  if (pointer !== null) targets.push({ target: pointer.path, isDirectory: pointer.isDirectory });
  const nodeModules = path.join(layout.worktreePath, "node_modules");
  const modulesStat = fs.lstatSync(nodeModules, { throwIfNoEntry: false });
  if (modulesStat && !modulesStat.isSymbolicLink()) {
    targets.push({ target: nodeModules, isDirectory: modulesStat.isDirectory() });
  }
  const worktreeStat = fs.lstatSync(layout.worktreePath, { throwIfNoEntry: false });
  if (worktreeStat && !worktreeStat.isSymbolicLink()) {
    targets.push({ target: layout.worktreePath, isDirectory: worktreeStat.isDirectory() });
  }
  acl.releaseSync(targets);
}

async function prepareLocked(
  layout: AttemptLayout,
  request: CheckoutAttemptFolderRequest,
  acl: AttemptFolderAclPort,
): Promise<SealedAttemptFolder> {
  const marker = readAttemptMarker(layout.markerPath, layout.attemptId);
  if (marker?.state === "sealed") {
    if (marker.enforced !== acl.enforced) {
      throw new AttemptFolderAclDriftError(layout.worktreePath, [
        `recorded enforced=${marker.enforced} but this host enforces ${acl.enforced}`,
      ]);
    }
    const inspection = await inspectSealedAttempt(layout, marker.capabilitySid, acl, marker.gitPointer, marker.fingerprints ?? null);
    if (inspection.problems.length === 0) return sealedResult(layout, marker, "reused", null);
    if (request.adoptNonEmpty !== true) throw new AttemptFolderAclDriftError(layout.worktreePath, inspection.problems);
    return adoptLocked(layout, acl, "repaired");
  }
  if (marker?.state === "prepared") {
    // A crash between prepare and seal. A partial checkout is never trusted: its marks are released (they would
    // block the clear), the folder is cleared and filled again from scratch.
    releaseProtected(layout, acl);
    clearFolder(layout.worktreePath);
    return freshLocked(layout, request, acl);
  }
  // No marker, or a marker that failed to parse (treated as absent).
  if (!fs.existsSync(layout.worktreePath) || fs.readdirSync(layout.worktreePath).length === 0) {
    return freshLocked(layout, request, acl);
  }
  if (request.adoptNonEmpty !== true) throw new WorktreeNotEmptyError(layout.worktreePath);
  return adoptLocked(layout, acl, "adopted");
}

async function freshLocked(
  layout: AttemptLayout,
  request: CheckoutAttemptFolderRequest,
  acl: AttemptFolderAclPort,
): Promise<SealedAttemptFolder> {
  fs.mkdirSync(layout.worktreePath, { recursive: true });
  // Refused BEFORE any ACL, label or marker change, so a foreign or populated folder is never touched.
  if (fs.readdirSync(layout.worktreePath).length > 0) throw new WorktreeNotEmptyError(layout.worktreePath);
  clearFolder(layout.tempPath);
  fs.mkdirSync(layout.tempPath, { recursive: true });
  const sid = acl.newCapabilitySid();
  // The prepared marker is written BEFORE any ACL is applied: a crash after this point is detectable next time.
  writeMarker(layout.markerPath, {
    v: 1,
    attemptId: layout.attemptId,
    state: "prepared",
    enforced: acl.enforced,
    capabilitySid: sid,
    gitPointer: true,
    updatedAt: new Date().toISOString(),
  });
  if (sid !== null) {
    await acl.prepareEmpty({ worktree: layout.worktreePath, temp: layout.tempPath, capabilitySid: sid });
  }
  await request.fill(layout.worktreePath);
  const pointer = gitPointerOf(layout.worktreePath);
  if (pointer === null) {
    throw new AttemptFolderFillError(layout.worktreePath, "no .git pointer was created");
  }
  if (sid !== null) await acl.protect(pointer.path, sid, pointer.isDirectory);
  const nodeModules = ensureNodeModules(layout.worktreePath);
  // A pool tree is labelled Medium at refill, before it is attached, so the seal does not walk it again. Any node_modules
  // without that label is protected here on the slow path, so none is ever sealed unprotected.
  if (sid !== null && !(await isMediumLabelled(nodeModules, sid, acl))) await acl.protect(nodeModules, sid, true);
  const inspection = await inspectSealedAttempt(layout, sid, acl, true, "seal");
  if (sid !== null && inspection.problems.length > 0) {
    throw new AttemptFolderAclDriftError(layout.worktreePath, inspection.problems);
  }
  const sealed = writeMarker(layout.markerPath, {
    v: 1,
    attemptId: layout.attemptId,
    state: "sealed",
    enforced: acl.enforced,
    capabilitySid: sid,
    gitPointer: gitPointerOf(layout.worktreePath) !== null,
    fingerprints: inspection.fingerprints,
    updatedAt: new Date().toISOString(),
  });
  return sealedResult(layout, sealed, "created", null);
}

async function adoptLocked(
  layout: AttemptLayout,
  acl: AttemptFolderAclPort,
  outcome: "adopted" | "repaired",
): Promise<SealedAttemptFolder> {
  fs.mkdirSync(layout.worktreePath, { recursive: true });
  clearFolder(layout.tempPath);
  fs.mkdirSync(layout.tempPath, { recursive: true });
  // Drop any sealed record first. A crash during the walk then leaves NO marker, so the next attempt re-walks.
  fs.rmSync(layout.markerPath, { force: true });
  const sid = acl.newCapabilitySid();
  let walked: WalkCounts | null = null;
  let fingerprints: AttemptFingerprints | null = null;
  if (sid !== null) {
    await acl.prepareEmpty({ worktree: layout.worktreePath, temp: layout.tempPath, capabilitySid: sid, requireEmpty: false });
    walked = await acl.tree(layout.worktreePath, sid, "allow");
    const pointer = gitPointerOf(layout.worktreePath);
    if (pointer !== null) await acl.protect(pointer.path, sid, pointer.isDirectory);
    // node_modules is created if absent (before any install), then the walk marks its existing content and
    // protect adds the root's own user-SID delete deny.
    const nodeModules = ensureNodeModules(layout.worktreePath);
    await acl.tree(nodeModules, sid, "deny");
    await acl.protect(nodeModules, sid, true);
    const inspection = await inspectSealedAttempt(layout, sid, acl, pointer !== null, "seal");
    if (inspection.problems.length > 0) throw new AttemptFolderAclDriftError(layout.worktreePath, inspection.problems);
    fingerprints = inspection.fingerprints;
  } else {
    ensureNodeModules(layout.worktreePath);
  }
  const sealed = writeMarker(layout.markerPath, {
    v: 1,
    attemptId: layout.attemptId,
    state: "sealed",
    enforced: acl.enforced,
    capabilitySid: sid,
    gitPointer: gitPointerOf(layout.worktreePath) !== null,
    fingerprints,
    updatedAt: new Date().toISOString(),
  });
  return sealedResult(layout, sealed, outcome, walked);
}

export interface SealedInspection {
  /** Empty when every mark, label and fingerprint is as required. */
  readonly problems: string[];
  /** Fingerprints of the current state (null when nothing is enforced). */
  readonly fingerprints: AttemptFingerprints | null;
}

/**
 * Checks one sealed (or just-sealing) attempt folder. `recorded` is "seal" while the marker is being written, and the
 * fingerprints stored at seal when re-checking an acquire. A folder whose recorded fingerprints are absent or differ
 * is refused, so a sandboxed process that replaced `.git` or `node_modules` is detected before any result is trusted.
 */
export async function inspectSealedAttempt(
  layout: Pick<AttemptLayout, "worktreePath" | "tempPath">,
  sid: string | null,
  acl: AttemptFolderAclPort,
  expectGitPointer: boolean,
  recorded: AttemptFingerprints | "seal" | null,
): Promise<SealedInspection> {
  const pointer = gitPointerOf(layout.worktreePath);
  if (sid === null) {
    return { problems: expectGitPointer && pointer === null ? ["no .git pointer"] : [], fingerprints: null };
  }
  const nodeModules = path.join(layout.worktreePath, "node_modules");
  const problems: string[] = [];
  const checks: Array<{ label: string; target: string; isDirectory: boolean; accept: (state: AttemptAclState) => boolean }> = [
    {
      label: "worktree is missing its Modify grant, Low label, or user DELETE_CHILD deny",
      target: layout.worktreePath,
      isDirectory: true,
      accept: (state) => state.allowModify && state.label.includes(LOW_LABEL) && state.userDenyDeleteChild,
    },
  ];
  if (!fs.existsSync(layout.tempPath)) {
    problems.push("temp folder is missing");
  } else {
    checks.push({
      label: "temp folder is missing its Modify grant or Low label",
      target: layout.tempPath,
      isDirectory: true,
      accept: (state) => state.allowModify && state.label.includes(LOW_LABEL),
    });
  }
  if (pointer === null) {
    if (expectGitPointer) problems.push("no .git pointer");
  } else {
    const medium = pointer.isDirectory ? DIR_MEDIUM_LABEL : FILE_MEDIUM_LABEL;
    checks.push({
      label: ".git pointer is missing its write deny, Medium label, or user DELETE deny",
      target: pointer.path,
      isDirectory: pointer.isDirectory,
      accept: (state) => state.denyWrite && state.label.includes(medium) && state.userDenyDelete,
    });
  }
  if (!fs.existsSync(nodeModules)) {
    problems.push("node_modules is missing (it must exist with its marks before install)");
  } else {
    checks.push({
      label: "node_modules is missing its Medium label, or the user DELETE deny that goes with its write deny",
      target: nodeModules,
      isDirectory: true,
      // A pool tree carries the Medium label alone. A tree that also has the capability write deny must have the user DELETE deny.
      accept: (state) => state.label.includes(DIR_MEDIUM_LABEL) && (!state.denyWrite || state.userDenyDelete),
    });
  }
  const states = await acl.verifyAll(checks.map((check) => ({ target: check.target, capabilitySid: sid, isDirectory: check.isDirectory })));
  const byLabel = new Map<string, AttemptAclState | null>();
  checks.forEach((check, index) => {
    const state = states[index] ?? null;
    byLabel.set(check.label, state);
    if (state === null || !check.accept(state)) problems.push(check.label);
  });
  const pointerState = pointer === null ? null : byLabel.get(checks.find((c) => c.target === pointer.path)?.label ?? "") ?? null;
  const modulesState = fs.existsSync(nodeModules)
    ? byLabel.get(checks.find((c) => c.target === nodeModules)?.label ?? "") ?? null
    : null;
  const fingerprints: AttemptFingerprints = {
    gitPointer: pointer === null || pointerState === null ? null : fingerprintOf(pointerState, pointer.isDirectory ? null : fs.readFileSync(pointer.path)),
    nodeModules: modulesState === null ? null : fingerprintOf(modulesState, null),
  };
  if (recorded !== "seal") {
    if (recorded === null) {
      problems.push("sealed record has no fingerprints (created before the Low-integrity design)");
    } else {
      if (recorded.gitPointer !== fingerprints.gitPointer) problems.push(".git pointer changed since seal");
      if (recorded.nodeModules !== fingerprints.nodeModules) problems.push("node_modules root changed since seal");
    }
  }
  return { problems, fingerprints };
}

/** Returns the ACL problems of a sealed folder. An empty list means every mark is present. */
export async function verifySealedAttempt(
  layout: Pick<AttemptLayout, "worktreePath" | "tempPath">,
  sid: string | null,
  acl: AttemptFolderAclPort,
  expectGitPointer: boolean,
): Promise<string[]> {
  return (await inspectSealedAttempt(layout, sid, acl, expectGitPointer, "seal")).problems;
}

function fingerprintOf(state: AttemptAclState, content: Buffer | null): string {
  const hash = createHash("sha256");
  hash.update(state.acl);
  hash.update("\n");
  hash.update(state.label);
  if (content !== null) {
    hash.update("\n");
    hash.update(createHash("sha256").update(content).digest("hex"));
  }
  return hash.digest("hex");
}

function safeGitPointerOf(worktreePath: string): { path: string; isDirectory: boolean } | null {
  try {
    return gitPointerOf(worktreePath);
  } catch {
    return null;
  }
}

function gitPointerOf(worktreePath: string): { path: string; isDirectory: boolean } | null {
  const gitPath = path.join(worktreePath, ".git");
  const stat = fs.lstatSync(gitPath, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink()) throw new AttemptFolderLinkRefusedError(gitPath);
  return { path: gitPath, isDirectory: stat.isDirectory() };
}

/** True when node_modules already carries the Medium label. Reads its root object only, so it costs no walk. */
async function isMediumLabelled(nodeModules: string, sid: string, acl: AttemptFolderAclPort): Promise<boolean> {
  const state = await acl.verify(nodeModules, sid, true);
  return state !== null && state.label.includes(DIR_MEDIUM_LABEL);
}

function ensureNodeModules(worktreePath: string): string {
  const dir = path.join(worktreePath, "node_modules");
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) {
    fs.mkdirSync(dir);
    return dir;
  }
  if (stat.isSymbolicLink()) throw new AttemptFolderLinkRefusedError(dir);
  if (!stat.isDirectory()) throw new AttemptFolderFillError(worktreePath, "node_modules exists and is not a directory");
  return dir;
}

function sealedResult(
  layout: AttemptLayout,
  marker: AttemptMarker,
  outcome: AttemptOutcome,
  walked: WalkCounts | null,
): SealedAttemptFolder {
  return {
    attemptId: layout.attemptId,
    worktreePath: layout.worktreePath,
    tempPath: layout.tempPath,
    markerPath: layout.markerPath,
    aclEnforced: marker.enforced,
    capabilitySid: marker.capabilitySid,
    outcome,
    walked,
  };
}

export function readAttemptMarker(markerPath: string, attemptId: string): AttemptMarker | null {
  if (!fs.existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Partial<AttemptMarker>;
    if (parsed.v !== 1 || parsed.attemptId !== attemptId) return null;
    if (parsed.state !== "prepared" && parsed.state !== "sealed") return null;
    if (typeof parsed.enforced !== "boolean") return null;
    if (typeof parsed.gitPointer !== "boolean") return null;
    if (parsed.capabilitySid !== null && typeof parsed.capabilitySid !== "string") return null;
    if (parsed.state === "sealed" && parsed.enforced && typeof parsed.capabilitySid !== "string") return null;
    return parsed as AttemptMarker;
  } catch {
    return null;
  }
}

function writeMarker(markerPath: string, marker: AttemptMarker): AttemptMarker {
  const tmp = `${markerPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(marker)}\n`, "utf8");
  fs.renameSync(tmp, markerPath);
  return marker;
}

function clearFolder(target: string): void {
  if (!fs.existsSync(target)) return;
  for (const entry of fs.readdirSync(target)) {
    removeTreeWithRetry(path.join(target, entry));
  }
}

/**
 * Serializes prepares of the same folder: an in-process chain plus a lock file created with the exclusive flag.
 * A lock older than STALE_LOCK_MS is treated as left by a crashed process and removed.
 */
async function withAttemptLock<T>(layout: AttemptLayout, fn: () => Promise<T>): Promise<T> {
  const key = layout.worktreePath;
  const previous = inProcessLocks.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  inProcessLocks.set(key, chained);
  await previous;
  try {
    await acquireFileLock(layout.lockPath);
    try {
      return await fn();
    } finally {
      fs.rmSync(layout.lockPath, { force: true });
    }
  } finally {
    release();
    if (inProcessLocks.get(key) === chained) inProcessLocks.delete(key);
  }
}

async function acquireFileLock(lockPath: string): Promise<void> {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (isStale(lockPath)) {
        fs.rmSync(lockPath, { force: true });
        continue;
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
  throw new AttemptFolderBusyError(lockPath);
}

function isStale(lockPath: string): boolean {
  try {
    return Date.now() - fs.statSync(lockPath).mtimeMs > STALE_LOCK_MS;
  } catch {
    return false;
  }
}

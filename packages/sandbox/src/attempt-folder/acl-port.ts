import { TierCLaunchError } from "../tier-c-d-selector/errors.js";
import { sharedTierCBroker, type TierCBrokerApi } from "../tier-c-d-selector/tier-c-broker.js";
import { createSyntheticCapabilitySid } from "../tier-c-d-selector/capability-sid.js";

export interface AttemptAclState {
  readonly exists: boolean;
  readonly reparse: boolean;
  readonly allowModify: boolean;
  readonly denyWrite: boolean;
  /** An explicit Deny for the current user SID is present (blocks delete for the sandboxed token). */
  readonly userDeny: boolean;
  /** A user-SID Deny covers DELETE on this object itself (the `.git` pointer, node_modules). */
  readonly userDenyDelete: boolean;
  /** A user-SID Deny covers DELETE_CHILD on this directory (the worktree root). */
  readonly userDenyDeleteChild: boolean;
  /** Mandatory-label SDDL, for example `S:AI(ML;OICI;NW;;;LW)`. Empty when no label is set. */
  readonly label: string;
  /** DACL SDDL. Together with the label it fingerprints the object's security state. */
  readonly acl: string;
}

export interface AclCheckTarget {
  readonly target: string;
  readonly capabilitySid: string;
  readonly isDirectory: boolean;
}

export interface WalkCounts {
  readonly applied: number;
  readonly skippedReparse: number;
}

/**
 * Applies and reads back the write ACLs that make an attempt folder sandbox-writable. The Windows Tier C port
 * uses the real broker. The POSIX port is an explicit no-op: POSIX sandbox tiers isolate with their own
 * mechanisms, so no ACL is claimed. Every method that reads state returns `null` when nothing is enforced.
 */
export interface AttemptFolderAclPort {
  readonly enforced: boolean;
  newCapabilitySid(): string | null;
  /**
   * Grants Modify on the worktree and its temp folder, labels both Low so the sandbox can write them, and denies
   * DELETE_CHILD to the user on the worktree root. Both must be empty or freshly created.
   */
  prepareEmpty(input: {
    readonly worktree: string;
    readonly temp: string;
    readonly capabilitySid: string;
    /** False only for the opt-in adopt walk of a populated folder. Default true. */
    readonly requireEmpty?: boolean;
  }): Promise<void>;
  /** Protects one existing file or directory: write deny, Medium label, user-SID DELETE deny. */
  protect(target: string, capabilitySid: string, isDirectory: boolean): Promise<void>;
  /**
   * Medium label on one existing pool node_modules tree, in one label write. Pool trees are protected here, at refill
   * and before a miss attaches, never at checkout. Carries no capability SID: the pool does not know the attempt's.
   */
  protectPool(target: string): Promise<void>;
  verify(target: string, capabilitySid: string, isDirectory: boolean): Promise<AttemptAclState | null>;
  /** Batched verify: one broker process for several objects. Results keep the order of `items`. */
  verifyAll(items: readonly AclCheckTarget[]): Promise<ReadonlyArray<AttemptAclState | null>>;
  /** Removes the user-SID deny rules so the app can delete the objects. Used only at disposal. One broker call. */
  releaseSync(targets: readonly { readonly target: string; readonly isDirectory: boolean }[]): void;
  /** Explicit opt-in walk of an existing tree. */
  tree(root: string, capabilitySid: string, mode: "allow" | "deny"): Promise<WalkCounts | null>;
}

function requireOk(result: { ok: boolean; error?: string }, action: string): void {
  if (!result.ok) throw new TierCLaunchError(result.error ?? `Tier C ${action} failed.`);
}

function stateOf(part: {
  exists?: boolean;
  reparse?: boolean;
  allowModify?: boolean;
  denyWrite?: boolean;
  userDeny?: boolean;
  userDenyDelete?: boolean;
  userDenyDeleteChild?: boolean;
  label?: string;
  acl?: string;
}): AttemptAclState {
  return {
    exists: part.exists === true,
    reparse: part.reparse === true,
    allowModify: part.allowModify === true,
    denyWrite: part.denyWrite === true,
    userDeny: part.userDeny === true,
    userDenyDelete: part.userDenyDelete === true,
    userDenyDeleteChild: part.userDenyDeleteChild === true,
    label: part.label ?? "",
    acl: part.acl ?? "",
  };
}

export function createTierCAttemptFolderAcl(broker: TierCBrokerApi = sharedTierCBroker()): AttemptFolderAclPort {
  return {
    enforced: true,
    newCapabilitySid: () => createSyntheticCapabilitySid(),
    async prepareEmpty(input) {
      requireOk(await broker.prepare({ ...input, requireEmpty: input.requireEmpty !== false }), "prepare");
    },
    async protect(target, capabilitySid, isDirectory) {
      requireOk(await broker.protect({ path: target, capabilitySid, isDirectory }), "protect");
    },
    async protectPool(target) {
      requireOk(await broker.protectPool({ path: target }), "protect-pool");
    },
    async verify(target, capabilitySid, isDirectory) {
      const result = await broker.verify({ path: target, capabilitySid, isDirectory });
      requireOk(result, "verify");
      return stateOf(result);
    },
    async verifyAll(items) {
      if (items.length === 0) return [];
      const result = await broker.verifyMany({
        items: items.map((item) => ({ path: item.target, capabilitySid: item.capabilitySid, isDirectory: item.isDirectory })),
      });
      requireOk(result, "verify-many");
      const parts = result.results ?? [];
      if (parts.length !== items.length) {
        throw new TierCLaunchError(`Tier C verify-many returned ${parts.length} results for ${items.length} objects.`);
      }
      return parts.map((part) => {
        requireOk(part, "verify");
        return stateOf(part);
      });
    },
    releaseSync(targets) {
      if (targets.length === 0) return;
      const result = broker.releaseSync(targets.map((item) => ({ path: item.target, isDirectory: item.isDirectory })));
      requireOk(result, "release");
      for (const entry of result.results ?? []) requireOk(entry, "release");
    },
    async tree(root, capabilitySid, mode) {
      const result = await broker.tree({ root, capabilitySid, mode });
      requireOk(result, "tree");
      return { applied: result.applied ?? 0, skippedReparse: result.skippedReparse ?? 0 };
    },
  };
}

export const NOOP_ATTEMPT_FOLDER_ACL: AttemptFolderAclPort = {
  enforced: false,
  newCapabilitySid: () => null,
  async prepareEmpty() {},
  async protect() {},
  async protectPool() {},
  async verify() {
    return null;
  },
  async verifyAll(items) {
    return items.map(() => null);
  },
  releaseSync() {},
  async tree() {
    return null;
  },
};

/** The ACL port for this host: the real Tier C broker on Windows, the explicit no-op everywhere else. */
export function defaultAttemptFolderAcl(): AttemptFolderAclPort {
  return process.platform === "win32" ? createTierCAttemptFolderAcl() : NOOP_ATTEMPT_FOLDER_ACL;
}

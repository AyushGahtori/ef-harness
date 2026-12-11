import { ATTEMPT_ROOT_SENTINEL } from "./constants.js";

export class AttemptFolderInvalidIdError extends Error {
  readonly code = "attempt_id_invalid" as const;

  constructor(attemptId: string) {
    super(
      `Attempt id ${JSON.stringify(attemptId)} is not a safe folder name. Use 1-64 letters, digits, "_" or "-", starting with a letter or digit.`,
    );
    this.name = "AttemptFolderInvalidIdError";
  }
}

/** The attempt root exists but the app did not create it, so no ACL may be applied under it. */
export class AttemptRootForeignError extends Error {
  readonly code = "attempt_root_foreign" as const;

  constructor(root: string) {
    super(
      `Refusing to prepare an attempt folder under ${root}: the app did not create that root (no ${ATTEMPT_ROOT_SENTINEL} sentinel). Brownfield and user repositories are never re-permissioned; check out an app-owned worktree instead.`,
    );
    this.name = "AttemptRootForeignError";
  }
}

/** A folder has no sealed attempt record, so the Tier C provider will not run commands in it. */
export class AttemptFolderNotSealedError extends Error {
  readonly code = "attempt_folder_not_sealed" as const;

  constructor(worktreePath: string, detail: string) {
    super(`Attempt folder ${worktreePath} is not sealed: ${detail}. Prepare it with checkoutAttemptFolder first.`);
    this.name = "AttemptFolderNotSealedError";
  }
}

/** The sealed attempt's ACLs no longer match the record (grant or deny mark missing). */
export class AttemptFolderAclDriftError extends Error {
  readonly code = "attempt_folder_acl_drift" as const;

  constructor(worktreePath: string, problems: readonly string[]) {
    super(`Attempt folder ${worktreePath} has drifted from its sealed ACL state: ${problems.join("; ")}.`);
    this.name = "AttemptFolderAclDriftError";
  }
}

/** The app-side checkout did not leave a `.git` pointer (file) or directory behind. */
export class AttemptFolderFillError extends Error {
  readonly code = "attempt_fill_incomplete" as const;

  constructor(worktreePath: string, detail: string) {
    super(`Checkout into ${worktreePath} did not complete: ${detail}.`);
    this.name = "AttemptFolderFillError";
  }
}

/** `.git` or `node_modules` is a symbolic link or junction, so it cannot be marked safely. */
export class AttemptFolderLinkRefusedError extends Error {
  readonly code = "attempt_folder_link_refused" as const;

  constructor(target: string) {
    super(`Refusing to mark ${target}: it is a symbolic link or junction, and marks are never applied through links.`);
    this.name = "AttemptFolderLinkRefusedError";
  }
}

/** Another process or call holds the attempt lock and did not release it in time. */
export class AttemptFolderBusyError extends Error {
  readonly code = "attempt_folder_busy" as const;

  constructor(lockPath: string) {
    super(`Attempt folder lock ${lockPath} is held by another prepare. Retry after it finishes.`);
    this.name = "AttemptFolderBusyError";
  }
}

/**
 * A path could not be removed: Windows still reports it busy or denied after bounded retries. The message names the
 * path, so the caller can tell which handle or mark is blocking the removal.
 */
export class AttemptFolderLockedError extends Error {
  readonly code = "attempt_folder_locked" as const;
  readonly lockedPath: string;

  constructor(lockedPath: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Could not remove ${lockedPath} after bounded retries. A process may still hold a handle to it, or a protection mark may still deny deletion. Underlying error: ${detail}`,
    );
    this.name = "AttemptFolderLockedError";
    this.lockedPath = lockedPath;
  }
}

/**
 * The outcome a failed `connections.saveKey` returns to the settings window (BUG-043). The window shows `message`, so it
 * says why the key was not saved instead of a bare RPC error. The key itself is never part of the text.
 */
export interface SaveKeyFailure {
  readonly outcome: "failed";
  readonly message: string;
}

const MAX_MESSAGE_CHARS = 240;
const CREDENTIAL_SERVICE_DOWN = /VaultSvc|Credential Manager|CredWrite|specified logon session does not exist|ERROR_NO_SUCH_LOGON_SESSION|0x80070520/i;
const FALLBACK = "the daemon could not save the key. Try again.";

/** A readable reason for a failed save. `rawKey` is removed from the text if an error happens to echo it. */
export function saveKeyFailure(error: unknown, rawKey = ""): SaveKeyFailure {
  let reason = readableReason(error);
  // S9: the Windows service behind saved keys is sometimes stopped after a reboot, and its error names no cause.
  if (CREDENTIAL_SERVICE_DOWN.test(reason)) reason = "Windows Credential Manager is not running. Start the \"Credential Manager\" service (or restart the computer), then save again.";
  const secret = rawKey.trim();
  if (secret.length > 0) reason = reason.split(secret).join("[key]");
  return { outcome: "failed", message: `Not saved: ${reason}`.slice(0, MAX_MESSAGE_CHARS) };
}

function readableReason(error: unknown): string {
  const issues = zodIssuesOf(error);
  if (issues !== null) {
    const parts = issues.slice(0, 3).map((issue) => {
      const field = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join(".") : "request";
      return `${field}: ${typeof issue.message === "string" ? issue.message : "not valid"}`;
    });
    return `the request is not valid (${parts.join("; ")})`;
  }
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : FALLBACK;
}

/** The issue list of a schema error (`{ issues: [...] }`), or null when the value is not one. */
function zodIssuesOf(error: unknown): Array<{ path?: unknown; message?: unknown }> | null {
  if (typeof error !== "object" || error === null) return null;
  const issues = (error as { issues?: unknown }).issues;
  return Array.isArray(issues) ? (issues as Array<{ path?: unknown; message?: unknown }>) : null;
}

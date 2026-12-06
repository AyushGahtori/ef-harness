import { LocalPacketSecurityRedactor } from "./local-redactor.js";

// A type alias, not an interface, so it can be passed where a `Record<string, unknown>` of log fields is expected.
export type DescribedError = {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
};

const redactor = new LocalPacketSecurityRedactor();

/**
 * A log-safe description of whatever was thrown: its name, message (secrets redacted) and `code` when it
 * has one. Never includes the stack or the original object, so it is safe to put in a log line.
 */
export function describeError(error: unknown): DescribedError {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      message: redactor.redact(error.message),
      ...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}),
    };
  }
  return { name: typeof error, message: redactor.redact(typeof error === "string" ? error : safeJson(error)) };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // A value that cannot be serialised (cycles, BigInt) is described by its type name instead.
    return Object.prototype.toString.call(value);
  }
}

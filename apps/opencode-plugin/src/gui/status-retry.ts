/**
 * One folder's status, asked until it answers (B7, B8). The status RPC is unavailable until the folder's plugin instance is
 * up, and the instance boots when a location-scoped request reaches the host. So: ask; on failure, boot the location once,
 * then ask again a bounded number of times with a growing pause. A status event fills the header in as well.
 */
export interface StatusAsk<T> {
  readonly ask: () => Promise<T>;
  readonly put: (value: T) => void;
  /** A location-scoped request that boots the folder (the status RPC itself does not). Called once, on the first failure. */
  readonly boot: () => void;
  readonly schedule: (run: () => void, delayMs: number) => void;
  /** Internal: the attempt this call makes (0 for the first). */
  readonly attempt?: number;
  readonly maxAttempts?: number;
}

export const STATUS_RETRY_MAX_ATTEMPTS = 60;

/** The pause before the next ask: 1 s, 2 s, ... up to 5 s. */
export function statusRetryDelayMs(attempt: number): number {
  return Math.min(1_000 * (attempt + 1), 5_000);
}

export async function askStatusUntilAnswered<T>(input: StatusAsk<T>): Promise<void> {
  const attempt = input.attempt ?? 0;
  const maxAttempts = input.maxAttempts ?? STATUS_RETRY_MAX_ATTEMPTS;
  try {
    input.put(await input.ask());
  } catch {
    if (attempt === 0) input.boot();
    if (attempt < maxAttempts) {
      input.schedule(() => void askStatusUntilAnswered({ ...input, attempt: attempt + 1 }), statusRetryDelayMs(attempt));
    }
  }
}

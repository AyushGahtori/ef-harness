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

export const STATUS_RETRY_MAX_ATTEMPTS = 62;

const RETRY_STEPS_MS = [250, 500, 1_000, 2_000];

/** The pause before the next ask: 250 ms, 500 ms, 1 s, 2 s, then 5 s. */
export function statusRetryDelayMs(attempt: number): number {
  return RETRY_STEPS_MS[attempt] ?? 5_000;
}

/** An ask with no answer after this long counts as failed, so one lost call does not end the asking. */
export const STATUS_ASK_MS = 20_000;
/** The pause before asking again while the backend is too busy to answer in full, or has no AI connected. */
export const STATUS_FOLLOW_MS = 3_000;
/** The same while the backend is starting or not yet connected: the screen should not wait after it is ready. */
export const STATUS_OPENING_MS = 400;

export interface FollowedStatus {
  readonly connected: boolean;
  readonly busy?: boolean | undefined;
  readonly backend: { readonly state: string };
  readonly models?: { readonly known: boolean; readonly roleModels: number; readonly connections: number } | undefined;
}

/** Whether the header can stay as it is until an event says otherwise. A failed start waits for the person's Retry. */
export function statusSettled(status: FollowedStatus): boolean {
  if (status.backend.state === "failed") return true;
  // With no AI connected yet, ask on: a key saved on the Connections page sends no event, and the "Connect a model"
  // line would stay after the person had connected one.
  const unconnected = status.models?.known === true && status.models.roleModels === 0 && status.models.connections === 0;
  return status.connected && status.busy !== true && !unconnected;
}

/** Asks a folder again while its last status is not settled. One pending ask per folder, however many answers arrive. */
export function createStatusFollow(refresh: (directory: string) => void, schedule: (run: () => void, delayMs: number) => void) {
  const pending = new Set<string>();
  return (directory: string, status: FollowedStatus): void => {
    if (statusSettled(status) || pending.has(directory)) return;
    pending.add(directory);
    const opening = status.backend.state === "starting" || !status.connected;
    schedule(() => {
      pending.delete(directory);
      refresh(directory);
    }, opening ? STATUS_OPENING_MS : STATUS_FOLLOW_MS);
  };
}

async function answered<T>(ask: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no status within ${STATUS_ASK_MS} ms`)), STATUS_ASK_MS);
  });
  try {
    return await Promise.race([ask(), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function askStatusUntilAnswered<T>(input: StatusAsk<T>): Promise<void> {
  const attempt = input.attempt ?? 0;
  const maxAttempts = input.maxAttempts ?? STATUS_RETRY_MAX_ATTEMPTS;
  try {
    input.put(await answered(input.ask));
  } catch {
    if (attempt === 0) input.boot();
    if (attempt < maxAttempts) {
      input.schedule(() => void askStatusUntilAnswered({ ...input, attempt: attempt + 1 }), statusRetryDelayMs(attempt));
    }
  }
}

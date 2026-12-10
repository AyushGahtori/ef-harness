/** Waits between tries of a model call that failed because the network did. Three retries over about 20 s. */
export const NETWORK_RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000, 12_000];

/** Retries of one model call, gateway and network retries together. */
export const MAX_RETRIES_PER_CALL = 3;

/** The network retry waits that still fit under MAX_RETRIES_PER_CALL after the gateway has retried `gatewayRetries` times. */
export function networkRetryDelaysWithin(gatewayRetries: number): readonly number[] {
  return NETWORK_RETRY_DELAYS_MS.slice(0, Math.max(0, MAX_RETRIES_PER_CALL - gatewayRetries));
}

const TRANSIENT = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|other side closed|\bterminated\b|network|UND_ERR|\b(?:429|500|502|503|504)\b|overloaded|temporarily unavailable/i;

/** True for a failure that a later try can fix: the network dropped, or the provider was busy. */
export function isTransientNetworkError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const text = current instanceof Error ? `${current.name} ${current.message} ${String((current as { code?: unknown }).code ?? "")}` : String(current);
    if (TRANSIENT.test(text)) return true;
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

export interface NetworkRetryOptions {
  readonly delaysMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

/**
 * Runs `call`; when it throws a transient network error, waits and tries again (up to one try per delay), so a dropped
 * connection costs a pause instead of a weaker, template-written result. Any other error, and an aborted run, rethrow at once.
 */
export async function withNetworkRetry<T>(call: () => Promise<T>, options: NetworkRetryOptions = {}): Promise<T> {
  const delays = options.delaysMs ?? NETWORK_RETRY_DELAYS_MS;
  const aborted = (): boolean => options.signal?.aborted === true;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || aborted() || !isTransientNetworkError(error)) throw error;
      options.onRetry?.(attempt + 1, error, delay);
      await sleep(delay);
      if (aborted()) throw error;
    }
  }
}

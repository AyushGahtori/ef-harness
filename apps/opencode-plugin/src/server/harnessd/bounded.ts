/**
 * Rejects with `message` when `promise` has not settled within `ms`. The promise itself is not cancelled: a pipe client
 * that keeps reconnecting in the background still connects later, and a retry then joins it. Without this bound a
 * connect that never completes leaves the backend "starting" for ever, and every chat turn waits behind it.
 */
export function withinMs<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

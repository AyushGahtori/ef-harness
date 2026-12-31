// covers: AREA-CONN — a primer stores a shared prefix before its sibling calls start

/** Sibling calls that must share the prefix before a primer is worth its one extra call. */
export const PRIMER_MIN_SIBLINGS = 3;

/** Shared prefix size, in tokens, below which the provider's cache does not store a unit worth a primer. */
export const PRIMER_MIN_SHARED_TOKENS = 2048;

/**
 * Rough token count of text before a call is made: about four characters per token. Only used to decide
 * whether to prime; the receipts carry the provider's own count afterwards.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Whether sibling calls should wait for a primer. Only per-token API routes qualify: a subscription, a CLI or a
 * local server is never primed, because its calls are not billed per token and a primer would only add a call.
 */
export function shouldPrime(input: { readonly siblings: number; readonly sharedText: string; readonly perTokenRoute: boolean }): boolean {
  if (!input.perTokenRoute) return false;
  return input.siblings >= PRIMER_MIN_SIBLINGS && estimateTokens(input.sharedText) >= PRIMER_MIN_SHARED_TOKENS;
}

/**
 * Runs `prime` once, the first time any caller asks, and makes every caller wait for that same run. Siblings
 * that ask while the primer is in flight therefore start only after it has finished, and none of them pays
 * for the prefix a second time. A primer that fails resolves to `false`; the siblings run either way.
 */
export function primedGate(prime: () => Promise<boolean>): () => Promise<void> {
  let run: Promise<void> | undefined;
  return () => {
    run ??= prime().then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

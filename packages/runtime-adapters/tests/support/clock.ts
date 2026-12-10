/**
 * An injected clock for policy timing tests. Engines read the clock twice per decision (start and end), so a stepping
 * clock makes every decision take exactly `elapsedMs`, however loaded the real machine is. No test sleeps or reads the
 * wall clock to measure a decision.
 */
export function steppingClock(elapsedMs: number): () => number {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? 0 : elapsedMs;
  };
}

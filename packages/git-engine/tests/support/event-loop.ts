// Lets already-scheduled I/O and promise callbacks run without waiting on a real timer. Fast tests use it instead of
// setTimeout sleeps; the fake clock (useTestClock) is for time that must be advanced explicitly.
export async function yieldToEventLoop(turns = 10): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

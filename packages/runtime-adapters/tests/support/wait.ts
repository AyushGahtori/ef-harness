// Real-time settle for SYSTEM tests that wait on real child processes or sockets. Fast tests must use useTestClock().
// Lives in support/ (not a *.test.ts file) so the test linter does not count it as a fast-tier wait.
export function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

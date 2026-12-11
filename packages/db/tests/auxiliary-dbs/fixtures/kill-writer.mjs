// A child process for kill-integrity.system.test.ts: it writes through the real global broker in a loop until it is killed.
// It imports the built package (dist), the same code the daemon runs, and it never returns.
const { GlobalBrokerDb } = await import(new URL("../../../dist/auxiliary-dbs/index.js", import.meta.url).href);

const root = process.argv[2];
if (!root) throw new Error("usage: kill-writer.mjs <profile root>");
const db = GlobalBrokerDb.open({
  root,
  identity: { pid: process.pid, processStartTime: 1, hostname: "kill-integrity" },
  now: () => Date.now(),
});
let n = 0;
for (;;) {
  db.setSetting(`kill.loop.${n % 64}`, { n, payload: "x".repeat(2048) });
  n += 1;
}

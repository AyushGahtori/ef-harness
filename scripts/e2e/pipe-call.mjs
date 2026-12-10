// Scratch-profile IPC caller for the Wave 5 live smoke. Usage:
//   node scripts/e2e/pipe-call.mjs <profileDir> <pipeSuffix> <method> [paramsJson]
// The Windows pipe path is built as \\.\pipe\<pipeSuffix>, so the caller never has to escape backslashes.
// Connects to harnessd over its named pipe with the profile's session.token, sends one request and prints the
// JSON result (or the error) to stdout. It touches only the profile and pipe it is given.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [profileDir, pipeSuffix, method, paramsJson = "{}"] = process.argv.slice(2);
if (!profileDir || !pipeSuffix || !method) {
  process.stderr.write("usage: pipe-call.mjs <profileDir> <pipeSuffix> <method> [paramsJson]\n");
  process.exit(2);
}
const BS = String.fromCharCode(92);
const pipePath = `${BS}${BS}.${BS}pipe${BS}${pipeSuffix}`;
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ipc = await import(pathToFileURL(path.join(repo, "packages/ipc/dist/index.js")).href);
const client = new ipc.NamedPipeClient({
  pipePath,
  tokenPath: path.join(profileDir, "session.token"),
  clientName: "e2e-smoke",
  clientVersion: "0.0.0",
  requestTimeoutMs: 120_000,
  maxRetries: 0,
});
try {
  await client.start();
  const result = await client.request(method, JSON.parse(paramsJson));
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`pipe-call failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  try {
    await client.close();
  } catch {
    // Closing is best-effort: the process exits right after the single request.
  }
}

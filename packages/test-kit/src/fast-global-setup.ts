// Runs once in the main vitest process before the fast tier. It makes sure the daemon bundle matches the workspace
// source: a cache hit costs milliseconds, a changed input rebuilds it (about 2 s with esbuild). Workers load the file
// by its fixed path (see daemonBundlePath in daemon.ts).
import { ensureDaemonBundle } from "./daemon-bundle.js";

export default async function setup(): Promise<void> {
  await ensureDaemonBundle();
}

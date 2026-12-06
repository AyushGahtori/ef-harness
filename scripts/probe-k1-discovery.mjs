#!/usr/bin/env node
// Live check for K1 (prefix tree): replays a ten-turn discovery through EF's own ModelGateway and
// the real DeepSeek API, and prints the cache hit ratio the provider reports for each call.
//
//   NODE_USE_ENV_PROXY=1 node scripts/probe-k1-discovery.mjs [--turns=10] [--wait=6000] [--seed=0]
//   (NODE_USE_ENV_PROXY=1 makes Node's fetch use HTTPS_PROXY; only needed behind a proxy.)
//
// Needs a build first (`pnpm exec tsc -b apps/daemon`). The DeepSeek key comes from
// DEEPSEEK_API_KEY, or from the file named by EF_PROBE_DEEPSEEK_KEY_FILE. Where the sandbox adds the
// Authorization header itself (a network secret), any placeholder value works and none is needed.
// The key is never printed. Cost: one batch-resolve call per turn (about two thousand input tokens).
// Run it in a K0 checkout too to get the "before" number: the script uses nothing K1-only.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const { TelemetryDb } = await load("packages/db/dist/index.js");
const { DiscoveryPromptOrchestrator } = await load("packages/discovery/dist/index.js");
const { createModelGateway } = await load("apps/daemon/dist/models/model-gateway.js");

const arg = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const turnCount = arg("turns", 10);
const waitMs = arg("wait", 6000);
// --seed=N starts the project with N settled decisions, like a discovery that is already under way.
// A baseline shorter than about 256 tokens is too short for DeepSeek to serve from its cache at all.
const seed = arg("seed", 0);

function readKey() {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const file = process.env.EF_PROBE_DEEPSEEK_KEY_FILE;
  if (file) return readFileSync(file, "utf8").trim().split(/\r?\n/)[0].trim();
  return "placeholder-key-added-by-the-network";
}

const TURNS = [
  "I want to build SwipeMatch, a mobile-first web app where people swipe through profiles of adopted rescue dogs and match with a shelter. Keep it simple at first, a deck of cards and a match list.",
  "Users sign in with email and a password. I do not want social login in the first release. Shelters get a separate login to publish dogs and answer match requests from adopters.",
  "A dog profile has a name, age, breed, size, a short story, up to five photos and the shelter it belongs to. Photos can be uploaded from the phone camera and must be resized before storage.",
  "Swiping right sends a match request, swiping left hides the dog for thirty days. The shelter sees requests in an inbox and can accept or decline with a short message back to the adopter.",
  "Use whatever database and hosting you think is best, I only care that it is cheap and that I can back it up. I would like a clear answer on the stack before we build anything at all.",
  "Notifications: an adopter should get an email when a shelter answers. No push notifications in version one, and no in-app chat, only the short message attached to the answer.",
  "Searching and filters: size, age range and distance from the adopter. The distance filter should use the postcode the adopter typed in at sign up, never the live location of the phone.",
  "Moderation: shelters are verified by hand by me before they can publish. Reported dogs are hidden until I look at them. I will do this in a simple admin page that only I can open.",
  "Accessibility matters, so every swipe also needs a button, and the app must work with a screen reader. Dark mode is nice to have but not required for the first release of the product.",
  "Privacy: adopters can delete their account and all their data from the settings page. We keep match history for the shelter for ninety days after an answer and then remove it completely.",
].slice(0, turnCount);

const CRITERIA = [
  "product.purpose", "product.audience", "auth.method", "auth.social", "auth.shelter_roles", "data.dog_profile", "data.photos",
  "flow.swipe_right", "flow.swipe_left", "flow.shelter_inbox", "stack.database", "stack.hosting", "stack.frontend", "notify.email",
  "notify.push", "search.filters", "search.distance", "moderation.verification", "moderation.reports", "a11y.screen_reader",
  "a11y.dark_mode", "privacy.delete_account", "privacy.retention", "ops.backup", "ops.cost",
].map((id, index) => ({ id, questionId: `Q${String(index + 1)}` }));

// A fresh tag in the first turn keeps one run from warming the provider cache for the next.
TURNS[0] = `Project code ${Math.random().toString(36).slice(2, 10)}. ${TURNS[0]}`;

const dir = mkdtempSync(path.join(os.tmpdir(), "ef-probe-k1-"));
const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
const decisions = Object.fromEntries(
  Array.from({ length: seed }, (_, i) => [`earlier.decision_${String(i + 1).padStart(2, "0")}`, `Settled earlier: component ${i + 1} keeps its contract, schema and fixture together and the owner records every change in the log.`]),
);
const calls = [];
const gateway = createModelGateway({
  telemetry,
  projectId: "probe-k1",
  providerOverride: { provider: "deepseek", apiKey: readKey() },
  resolveProjectSnapshot: () => ({ decisions: { ...decisions } }),
  onLog: (_level, msg, fields) => {
    if (msg === "model call usage recorded") {
      const hit = Number(fields.cachedTokens ?? fields.cacheHitTokens ?? 0);
      const input = Number(fields.inputTokens ?? 0);
      calls.push({ input, hit, role: String(fields.role ?? "") });
    }
  },
});

let failure = null;
try {
  const orchestrator = new DiscoveryPromptOrchestrator(await gateway.discoveryModels());
  for (let n = 1; n <= TURNS.length; n += 1) {
    decisions[CRITERIA[n - 1].id] = `settled in turn ${n}`;
    const turns = TURNS.slice(0, n).map((text, i) => ({ id: `turn-${String(i + 1).padStart(4, "0")}`, author: "developer", text }));
    await orchestrator.runBatchResolve({ transcript: turns.map((t) => t.text).join("\n\n"), turns, criteria: CRITERIA });
    const last = calls.at(-1);
    console.log(`turn ${n}: ${calls.length} call(s) so far, last call input ${last?.input ?? "?"}, cached ${last?.hit ?? "?"}`);
    await sleep(waitMs); // DeepSeek builds its cache asynchronously
  }
  // A second role of the same project (the planner's chat) shares the preamble and the project snapshot
  // with discovery: its first call should find that prefix already cached by the discovery calls.
  const before = calls.length;
  await sleep(waitMs);
  await gateway.adapterForRole("planner").completeTurn({
    messages: [{ role: "user", text: "In one short sentence, which decisions are settled so far?" }],
    snapshot: "project",
    conversation: "chat",
    taskProfile: { kind: "chat" },
  });
  const chat = calls[before];
  console.log(`planner chat (second role, first call): input ${chat?.input ?? "?"}, cached ${chat?.hit ?? "?"}`);
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
} finally {
  telemetry.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failure !== null) {
  console.log(`FAIL ${failure.replace(readKey(), "<key>").slice(0, 300)}`);
  process.exit(1);
}
const after = calls.slice(1).filter((c) => c.role !== "planner");
const input = after.reduce((s, c) => s + c.input, 0);
const hit = after.reduce((s, c) => s + c.hit, 0);
console.log(`${calls.length} calls; after the first: ${hit}/${input} input tokens cached = ${input > 0 ? ((hit / input) * 100).toFixed(1) : "0.0"}%`);

// covers: EF Center plan Phase 6 — nothing the screens wait for is never sent, and nothing sent goes unnoticed
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { IGNORED_ACTIVITY_EVENTS } from "../../../../packages/shared-contracts/src/activity-text.js";
import { sectionsForEvent } from "../../src/bootstrap/section-publisher.js";

const root = path.resolve(import.meta.dirname, "../../../..");

function sources(folder: string): string[] {
  const full = path.join(root, folder);
  if (!fs.existsSync(full)) return [];
  return (fs.readdirSync(full, { recursive: true }) as string[])
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.endsWith(".d.ts") && !/node_modules|[\\/]dist[\\/]/.test(file))
    .map((file) => fs.readFileSync(path.join(full, file), "utf8"));
}

const packages = fs.readdirSync(path.join(root, "packages")).flatMap((name) => sources(`packages/${name}/src`));
const daemon = sources("apps/daemon/src");
const backend = [...daemon, ...packages].join("\n");
const screens = ["shell", "app", "swarm", "dashboard"].flatMap((folder) => sources(`apps/renderer/src/${folder}`)).join("\n");
const activityText = fs.readFileSync(path.join(root, "packages/shared-contracts/src/activity-text.ts"), "utf8");

const EVENT = "[a-z_]+\\.[a-zA-Z_.]*[a-zA-Z_]";

function matches(text: string, pattern: RegExp): string[] {
  return [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))].sort();
}

const listened = matches(screens, new RegExp(`(?:type === |type !== |case )"(${EVENT})"`, "g"));
/** The names OpenAI's and Codex's own streams use (`response.failed`, `turn.failed`, `thread.started`). The daemon reads these from the CLI's output, it never sends them to a screen. */
const PROVIDER_EVENT = /^(?:item|response|thread|turn)\./;
const sent = matches(backend, new RegExp(`(?:type: |publish\\(|emit\\w*\\()"(${EVENT})"`, "g")).filter((event) => !PROVIDER_EVENT.test(event));

/** Sent for other clients, or already covered another way. Each needs a reason. */
const NOT_FOR_THE_SCREENS: Readonly<Record<string, string>> = {
  "discovery.answered": "the next question arrives as discovery.card",
  "discovery.denominator_delta": "progress arrives as discovery.readiness",
  "discovery.denominator_snapshot": "progress arrives as discovery.readiness",
  "discovery.scope_ready": "the card and readiness events show it",
  "discovery.scope_reopened": "the card and readiness events show it",
  "events.resync": "the page reads a fresh snapshot whenever it reconnects",
  "preview.pointToFix.routed": "answered in the chat",
  "project.continued": "the project section of the snapshot changes",
};

describe("events between the backend and the screens", () => {
  it("finds both lists", () => {
    expect(listened.length).toBeGreaterThan(20);
    expect(sent.length).toBeGreaterThan(50);
  });

  it("sends every event a screen waits for", () => {
    expect(listened.filter((event) => !backend.includes(`"${event}"`))).toEqual([]);
  });

  it("does something with every event it sends, or ignores it on purpose", () => {
    const unnoticed = sent.filter(
      (event) =>
        sectionsForEvent(event).length === 0 &&
        !activityText.includes(`"${event}"`) &&
        !screens.includes(`"${event}"`) &&
        !IGNORED_ACTIVITY_EVENTS.includes(event) &&
        !(event in NOT_FOR_THE_SCREENS),
    );
    expect(unnoticed).toEqual([]);
  });
});

// covers: AREA-DAEMON-FEAT — prompt hashes match the committed prompt set
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { promptHashTable } from "@ef-harness/shared-contracts/prompts/prompt-entry.js";
import { DAEMON_PROMPTS, promptVersionOf } from "../../src/prompts/registry.js";
import { ROLE_PROMPT_ENTRIES } from "../../src/prompts/role-prompts.js";

const FILE = path.join(import.meta.dirname, "prompt-hashes.json");

describe("P04 daemon prompt registry", () => {
  it("pins every prompt text to a committed hash: change the text, bump the version", () => {
    const current = promptHashTable(DAEMON_PROMPTS);
    if (process.env.EF_UPDATE_PROMPT_HASHES === "1") fs.writeFileSync(FILE, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    const committed = JSON.parse(fs.readFileSync(FILE, "utf8")) as Record<string, { version: string; sha256: string }>;
    expect(Object.keys(current).sort()).toEqual(Object.keys(committed).sort());
    for (const [id, row] of Object.entries(current)) {
      const pinned = committed[id]!;
      if (pinned.sha256 !== row.sha256) {
        expect(row.version, `${id} changed text; bump its version and update prompt-hashes.json`).not.toBe(pinned.version);
      } else {
        expect(row.version).toBe(pinned.version);
      }
    }
    // A text change with a bumped version still has to refresh the file, so the file never lags the code.
    expect(current).toEqual(committed);
  });

  it("gives every entry a semver version and a stable id@version string", () => {
    for (const entry of DAEMON_PROMPTS) expect(entry.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(promptVersionOf("role.architect")).toBe("role.architect@1.0.0");
    expect(ROLE_PROMPT_ENTRIES.worker.text).toContain("implementation worker");
  });
});

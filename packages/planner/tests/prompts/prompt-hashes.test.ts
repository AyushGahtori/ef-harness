// covers: AREA-PLAN — pins every prompt text to a committed hash: change the text, bump the version
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { promptHashTable } from "@ef-harness/shared-contracts";
import { PLANNER_PROMPTS } from "../../src/prompts/index.js";

const FILE = path.join(import.meta.dirname, "prompt-hashes.json");

describe("P04 planner prompt registry", () => {
  it("pins every prompt text to a committed hash: change the text, bump the version", () => {
    const current = promptHashTable(PLANNER_PROMPTS);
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
    expect(current).toEqual(committed);
  });
});

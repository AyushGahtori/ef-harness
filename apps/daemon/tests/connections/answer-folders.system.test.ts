// covers: AREA-CONN — the folders `agy` is asked in are removed on exit, and a crashed run's at the next start.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { answerFolder, removeLeftoverAnswerFolders } from "../../src/connections/cli-answer-folders.js";
import { tempProfile } from "../bootstrap/support.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Antigravity's answer folders", () => {
  it("removes only EF's own that no live process uses", async () => {
    const temp = tempProfile("ef answers ");
    made.push(temp);
    // A process that has ended.
    const dead = String(spawnSync(process.execPath, ["-e", ""]).pid);
    const folder = (name: string): string => {
      const dir = path.join(temp, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "left.txt"), "x");
      return dir;
    };
    const left = folder(`ef-agy-answer-${dead}-Ab12Cd`);
    const kept = [
      folder(`ef-agy-answer-${String(process.pid)}-Ab12Cd`),
      folder(`ef-agy-answer-${dead}-mine`),
      folder("ef-agy-answer-notes"),
      folder(`my-ef-agy-answer-${dead}-Ab12Cd`),
      folder("someone-elses"),
    ];
    const link = path.join(temp, `ef-agy-answer-${dead}-Li12nk`);
    fs.symlinkSync(kept.at(-1)!, link, "junction");

    await removeLeftoverAnswerFolders(temp);

    expect(fs.existsSync(left)).toBe(false);
    for (const dir of [...kept, link]) expect(fs.existsSync(path.join(dir, "left.txt"))).toBe(true);
  });

  it("removes its own folder when EF exits", () => {
    const before = process.listeners("exit");
    const dir = answerFolder();
    made.push(dir);
    expect(path.basename(dir)).toMatch(new RegExp(`^ef-agy-answer-${String(process.pid)}-`));
    expect(answerFolder()).toBe(dir);
    const added = process.listeners("exit").filter((listener) => !before.includes(listener));
    expect(added).toHaveLength(1);
    process.removeListener("exit", added[0]!);
    (added[0] as (code: number) => void)(0);
    expect(fs.existsSync(dir)).toBe(false);
  });
});

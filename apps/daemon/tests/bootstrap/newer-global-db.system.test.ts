// covers: AREA-DURABLE — a global.db written by a newer EF stops the start with a plain reason and is not touched (S11)
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";
import { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { reportMainFailure, LAST_FATAL_FILE } from "../../src/bootstrap/harnessd-main.js";
import { globalDatabasePath } from "../../src/bootstrap/paths.js";

const start = (profileDir: string) =>
  new HarnessDaemon({
    profileDir,
    pipePath: uniquePipe("ef-newer-global"),
    daemonVersion: "test",
    sandboxTier: "off",
    idleMs: 60_000,
    handshakeMs: 5_000,
    simTask: false,
    simStepMs: 1,
    diffNote: "",
    largeDiffBytes: 1,
    probeOnStartup: false,
  });

describe("a global.db from a newer EF", () => {
  it("is left as it was, and the recorded start failure says to update", async () => {
    const profileDir = tempDir("ef-newer-global-");
    const first = start(profileDir);
    await first.start();
    await first.shutdown("test");
    const file = globalDatabasePath(profileDir);
    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 999");
    db.close();
    const before = fs.readFileSync(file);

    const refused = await start(profileDir).start().then(() => null, (error: unknown) => error as Error);
    expect(refused?.message).toContain("made by a newer EF");
    expect(refused?.message).toContain("Nothing was changed.");
    expect(fs.readFileSync(file).equals(before)).toBe(true);

    const code = process.exitCode;
    reportMainFailure(refused, { EF_HARNESS_PROFILE: profileDir });
    process.exitCode = code;
    // The launcher reads this file and turns it into what the person sees.
    const fatal = JSON.parse(fs.readFileSync(path.join(profileDir, LAST_FATAL_FILE), "utf8")) as { message: string };
    expect(fatal.message).toContain("made by a newer EF");
  });
});

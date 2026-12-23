// covers: AREA-LANDING — a finished build reaches the developer's folder without losing anything, and can be taken back
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commit, git, landingFixture, write } from "./landing-repo.js";

const read = (repo: string, file: string): string => fs.readFileSync(path.join(repo, file), "utf8");

describe("landing.*: the build goes into the folder", () => {
  it("a clean folder: the branch moves to the build, a safety point is kept, and nothing is left beside the folder", async () => {
    const f = landingFixture();
    const before = git(f.repo, "rev-parse", "HEAD");
    expect(await f.call("landing.status")).toMatchObject({ unlandedCommits: 1, targetBranch: "main" });
    expect(await f.call("landing.preflight")).toMatchObject({ path: "A", unlandedCommits: 1 });

    const result = await f.call("landing.execute");

    expect(result).toMatchObject({ ok: true, targetBranch: "main" });
    expect(read(f.repo, "app.txt")).toBe("new feature\n");
    expect(git(f.repo, "rev-parse", "HEAD")).toBe(git(f.repo, "rev-parse", "harness/integration"));
    expect(git(f.repo, "rev-parse", String(result.safetyRef))).toBe(before);
    expect(f.events.map((event) => event.type)).toEqual(["build.landed"]);
    expect(fs.readdirSync(f.parent)).toEqual(["app"]);
    expect(fs.existsSync(path.join(f.dataDir, "landing-receipts.db"))).toBe(true);
  });

  it("an edit to a file the build did not touch survives byte for byte", async () => {
    const f = landingFixture();
    write(f.repo, "notes.txt", "my half-written note\r\nsecond line");
    expect(await f.call("landing.preflight")).toMatchObject({ path: "B" });

    expect(await f.call("landing.execute")).toMatchObject({ ok: true });

    expect(read(f.repo, "notes.txt")).toBe("my half-written note\r\nsecond line");
    expect(read(f.repo, "app.txt")).toBe("new feature\n");
  });

  it("an edit to a file the build also changed stops the landing; a separate branch leaves the folder alone", async () => {
    const f = landingFixture();
    const before = git(f.repo, "rev-parse", "HEAD");
    write(f.repo, "app.txt", "my own version\n");
    expect(await f.call("landing.preflight")).toMatchObject({ path: "C", overlappingPaths: ["app.txt"] });

    expect(await f.call("landing.execute")).toMatchObject({ ok: false, haltedForOverlap: true });
    expect(await f.call("landing.execute", { overlapChoice: "cancel" })).toMatchObject({ ok: false });
    expect(read(f.repo, "app.txt")).toBe("my own version\n");
    expect(git(f.repo, "rev-parse", "HEAD")).toBe(before);

    const separate = await f.call("landing.execute", { overlapChoice: "land_separate_branch" });
    expect(separate).toMatchObject({ ok: true, newBranch: "ef/build" });
    expect(git(f.repo, "rev-parse", "ef/build")).toBe(git(f.repo, "rev-parse", "harness/integration"));
    expect(git(f.repo, "rev-parse", "HEAD")).toBe(before);
    expect(read(f.repo, "app.txt")).toBe("my own version\n");
    // A later build lands beside the first one instead of failing on the taken name.
    expect(await f.call("landing.execute", { overlapChoice: "land_separate_branch" })).toMatchObject({ ok: true, newBranch: "ef/build-2" });
  });

  it("the developer committed meanwhile: both sides end up on the branch", async () => {
    const f = landingFixture();
    commit(f.repo, { "mine.txt": "my commit\n" }, "my work");
    expect(await f.call("landing.preflight")).toMatchObject({ path: "D" });

    expect(await f.call("landing.execute")).toMatchObject({ ok: true });

    expect(read(f.repo, "app.txt")).toBe("new feature\n");
    expect(read(f.repo, "mine.txt")).toBe("my commit\n");
    expect(await f.call("landing.status")).toMatchObject({ unlandedCommits: 0 });
  });

  it("undo puts the branch back, once, and refuses when it would lose an edit", async () => {
    const f = landingFixture();
    const before = git(f.repo, "rev-parse", "HEAD");
    await f.call("landing.execute");

    write(f.repo, "app.txt", "edited after landing\n");
    expect(await f.call("landing.undo")).toMatchObject({ ok: false });
    expect(read(f.repo, "app.txt")).toBe("edited after landing\n");

    write(f.repo, "app.txt", "new feature\n");
    write(f.repo, "notes.txt", "unrelated edit\n");
    expect(await f.call("landing.undo")).toMatchObject({ ok: true, restoredSha: before });
    expect(git(f.repo, "rev-parse", "HEAD")).toBe(before);
    expect(read(f.repo, "app.txt")).toBe("old\n");
    expect(read(f.repo, "notes.txt")).toBe("unrelated edit\n");
    expect(await f.call("landing.undo")).toMatchObject({ ok: false, reason: "That merge is already undone." });
    expect(await f.call("landing.status")).toMatchObject({ canUndo: false });
    // A commit other than the one that was checked is not merged.
    expect(await f.call("landing.execute", { commit: "deadbeef" })).toMatchObject({ ok: false });
    // The build is still there to be landed again.
    expect(await f.call("landing.status")).toMatchObject({ unlandedCommits: 1 });
  });
});

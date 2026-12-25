// covers: AREA-EXEC — a built app's start files reach the person's folder, and a file of the person is never written over
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { READ_ME, START_CMD, START_SCRIPT, START_SH } from "@ef-harness/planner";
import { execGit } from "../../src/execution/git-exec.js";
import { renewAppFiles } from "../../src/execution/project-setup.js";
import { handleLandingMethod, type LandingRpcContext } from "../../src/rpc/landing-rpc.js";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const out = await execGit(["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd });
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
}

const read = (repo: string, file: string): string => fs.readFileSync(path.join(repo, file), "utf8");
const write = (repo: string, file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};

/** The person's folder, and next to it the branch a build works on, holding an app with this start line. */
async function project(start: string, own: Record<string, string> = {}): Promise<{ repo: string; land: () => Promise<unknown>; build: (files: Record<string, string>) => Promise<void> }> {
  const root = tempDir("ef-app-files");
  const repo = path.join(root, "work");
  fs.mkdirSync(repo);
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "user.name", "t");
  await git(repo, "config", "user.email", "t@t.invalid");
  write(repo, "notes.txt", "mine\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-m", "start");
  await git(repo, "branch", "harness/integration");
  const build = async (files: Record<string, string>): Promise<void> => {
    const side = path.join(root, `side-${String(Math.random()).slice(2)}`);
    await git(repo, "worktree", "add", side, "harness/integration");
    for (const [file, text] of Object.entries(files)) write(side, file, text);
    await git(side, "add", "-A");
    await git(side, "commit", "-m", "Integrate work");
    await git(repo, "worktree", "remove", side);
  };
  await build({ "package.json": JSON.stringify({ scripts: { start } }), "src/db/database.ts": "export {};\n" });
  for (const [file, text] of Object.entries(own)) write(repo, file, text);
  const ctx = {
    project: async () => ({ workspaceDir: repo, projectId: "p", stateDbPath: path.join(root, "data", "state.db") }) as never,
    publish: () => undefined,
    building: () => false,
  } satisfies LandingRpcContext;
  const land = async (): Promise<unknown> => {
    const handled = handleLandingMethod("landing.execute", {}, ctx);
    return handled.handled ? handled.result : null;
  };
  return { repo, land, build };
}

const HERE = "vite build && vite preview --host 127.0.0.1 --port 3000";

describe("the start files of a new app", () => {
  it("are in the person's folder after the build was put there", async () => {
    const { repo, land } = await project(HERE);
    expect(await renewAppFiles(repo)).toBe(true);
    expect(await renewAppFiles(repo)).toBe(false);
    expect(fs.existsSync(path.join(repo, START_CMD))).toBe(false);
    expect(await land()).toMatchObject({ ok: true });
    for (const file of [START_CMD, START_SH, START_SCRIPT, READ_ME]) expect(fs.existsSync(path.join(repo, file)), file).toBe(true);
    expect(read(repo, READ_ME)).toContain("db/app.sqlite");
    expect(await git(repo, "status", "--porcelain")).toBe("");
  });

  it("never replace a file of the person that has the same name", async () => {
    const { repo, land } = await project(HERE, { [READ_ME]: "my own page\n" });
    await renewAppFiles(repo);
    expect(await land()).toMatchObject({ ok: true });
    expect(read(repo, READ_ME)).toBe("my own page\n");
    expect(fs.existsSync(path.join(repo, START_SH))).toBe(true);
  });

  it("are updated only while untouched, and stay removed once the person removed them", async () => {
    const { repo, land } = await project(HERE);
    await renewAppFiles(repo);
    await land();
    write(repo, START_SH, `${read(repo, START_SH)}# mine\n`);
    await git(repo, "commit", "-am", "my change");
    fs.rmSync(path.join(repo, START_CMD));
    await git(repo, "commit", "-am", "I do not want it");
    await git(repo, "branch", "-f", "harness/integration", "main");
    // The app now lets other devices in: the page has to say so.
    const moved = await git(repo, "rev-parse", "harness/integration");
    write(repo, "package.json", JSON.stringify({ scripts: { start: HERE.replace("127.0.0.1", "0.0.0.0") } }));
    await git(repo, "commit", "-am", "others too");
    await git(repo, "branch", "-f", "harness/integration", "main");
    expect(await git(repo, "rev-parse", "harness/integration")).not.toBe(moved);
    expect(await renewAppFiles(repo)).toBe(true);
    const changed = await git(repo, "diff", "--name-only", "main", "harness/integration");
    expect(changed.split("\n")).toEqual([READ_ME]);
  });

  it("are not written for a command line tool", async () => {
    const { repo, build } = await project("node src/cli.ts");
    await build({ "src/cli.ts": "export {};\n" });
    expect(await renewAppFiles(repo)).toBe(false);
  });
});

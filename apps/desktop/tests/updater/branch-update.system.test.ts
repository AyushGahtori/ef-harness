import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BranchUpdateService,
  isUpdateBranchName,
  spawnCommandRunner,
  startBranchUpdateWatch,
  updateCommands,
  type CommandResult,
  type CommandRunner,
  type UpdateStatus,
} from "../../src/updater/branch-update.js";
import { repoRoot } from "@ef-harness/test-kit";

const BRANCH = "cursor/sample-update";

function result(code: number, stdout = "", stderr = ""): CommandResult {
  return { code, stdout, stderr };
}

function scripted(reply: (command: string, args: readonly string[]) => CommandResult): {
  calls: { command: string; args: readonly string[]; shell: boolean }[];
  runner: CommandRunner;
} {
  const calls: { command: string; args: readonly string[]; shell: boolean }[] = [];
  return {
    calls,
    runner: {
      async run(command, args, options) {
        calls.push({ command, args: [...args], shell: options?.shell === true });
        return reply(command, args);
      },
    },
  };
}

describe("branch update names", () => {
  it("accepts the checkout branch and refuses flags or path escapes", () => {
    expect(isUpdateBranchName("cursor/fix-credential-target-997a")).toBe(true);
    expect(isUpdateBranchName("main")).toBe(true);
    expect(isUpdateBranchName("HEAD")).toBe(false);
    expect(isUpdateBranchName("-rf")).toBe(false);
    expect(isUpdateBranchName("../outside")).toBe(false);
    expect(isUpdateBranchName("foo bar")).toBe(false);
    expect(isUpdateBranchName("origin/../x")).toBe(false);
    expect(isUpdateBranchName("")).toBe(false);
  });
});

describe("branch update service", () => {
  it("reports how many commits the checkout is behind its branch", async () => {
    const git = scripted((command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      if (args[0] === "rev-list") return result(0, "2\n");
      return result(1, "", `unexpected ${command}`);
    });
    const status = await new BranchUpdateService(git.runner).check();
    expect(status).toEqual({
      phase: "behind",
      branch: BRANCH,
      behind: 2,
      message: `2 commits behind origin/${BRANCH}`,
    });
    expect(git.calls.map((call) => call.args)).toEqual([
      ["rev-parse", "--abbrev-ref", "HEAD"],
      ["fetch", "--no-tags", "origin", BRANCH],
      ["rev-list", "--count", `HEAD..origin/${BRANCH}`],
    ]);
    expect(git.calls.every((call) => call.shell === false)).toBe(true);
  });

  it("stays quiet when the branch is already current or the network is down", async () => {
    const current = scripted((_command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      return result(0, "0\n");
    });
    expect((await new BranchUpdateService(current.runner).check()).phase).toBe("current");

    const offline = scripted((_command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      return result(128, "", "fatal: unable to access 'https://github.com/example': Could not resolve host");
    });
    expect((await new BranchUpdateService(offline.runner).check()).phase).toBe("offline");
  });

  it("does not fetch a branch name that is not a single safe ref", async () => {
    const git = scripted(() => result(0, "HEAD\n"));
    const status = await new BranchUpdateService(git.runner).check();
    expect(status.phase).toBe("unsupported");
    expect(git.calls).toHaveLength(1);
  });

  it("fast-forwards, builds, and asks for a restart", async () => {
    let behind = true;
    const git = scripted((command, args) => {
      if (command !== "git") return result(0);
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      if (args[0] === "rev-list") return result(0, behind ? "1\n" : "0\n");
      if (args[0] === "merge") {
        behind = false;
        return result(0);
      }
      return result(1);
    });
    const progress: UpdateStatus[] = [];
    const status = await new BranchUpdateService(git.runner).apply((next) => {
      progress.push(next);
    });
    expect(status.phase).toBe("restarting");
    expect(progress.some((item) => item.message === "Building...")).toBe(true);
    const commands = updateCommands();
    expect(git.calls.slice(-2).map((call) => [call.command, call.args, call.shell])).toEqual(
      commands.map((step) => [step.command, [...step.args], step.shell]),
    );
  });

  it("keeps the update available when the build fails, then finishes on retry", async () => {
    let builds = 0;
    const git = scripted((command, args) => {
      if (command !== "git") {
        builds += 1;
        return result(builds === 1 ? 1 : 0);
      }
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      if (args[0] === "rev-list") return result(0, builds === 0 ? "1\n" : "0\n");
      if (args[0] === "merge") return result(0);
      return result(1);
    });
    const service = new BranchUpdateService(git.runner);
    const failed = await service.apply();
    expect(failed.phase).toBe("error");
    expect(failed.message).toBe("Update downloaded, but install failed.");
    const again = await service.check();
    expect(again.phase).toBe("behind");
    const finished = await service.apply();
    expect(finished.phase).toBe("restarting");
  });

  it("does not build or rewrite history when the fast-forward is refused", async () => {
    const git = scripted((_command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      if (args[0] === "rev-list") return result(0, "1\n");
      if (args[0] === "merge") return result(1, "", "Not possible to fast-forward");
      return result(0);
    });
    const status = await new BranchUpdateService(git.runner).apply();
    expect(status.phase).toBe("error");
    expect(git.calls.some((call) => call.command === "pnpm")).toBe(false);
  });

  it("leaves a current checkout untouched", async () => {
    const git = scripted((_command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      return result(0, "0\n");
    });
    const status = await new BranchUpdateService(git.runner).apply();
    expect(status.phase).toBe("current");
    expect(git.calls.some((call) => call.args[0] === "merge")).toBe(false);
  });
});

describe("branch update watch", () => {
  it("shows a behind status and restarts only after a successful update", async () => {
    let behind = true;
    const git = scripted((command, args) => {
      if (command !== "git") return result(0);
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      if (args[0] === "fetch") return result(0);
      if (args[0] === "rev-list") return result(0, behind ? "1\n" : "0\n");
      if (args[0] === "merge") {
        behind = false;
        return result(0);
      }
      return result(1);
    });
    const seen: UpdateStatus[] = [];
    let relaunched = 0;
    let parked = 0;
    let canceled = false;
    const watch = startBranchUpdateWatch({
      repoRoot: process.cwd(),
      runner: git.runner,
      send: (status) => {
        seen.push(status);
      },
      relaunch: () => {
        relaunched += 1;
      },
      parkDaemon: async () => {
        parked += 1;
      },
      schedule: () => ({
        cancel() {
          canceled = true;
        },
      }),
    });
    await watch.ready;
    expect(seen.at(-1)?.phase).toBe("behind");
    await watch.apply();
    expect(seen.at(-1)?.phase).toBe("restarting");
    expect(relaunched).toBe(1);
    expect(parked).toBe(1);
    watch.stop();
    expect(canceled).toBe(true);
  });

  it("does not relaunch when the branch cannot be fetched", async () => {
    const git = scripted((_command, args) => {
      if (args[0] === "rev-parse") return result(0, `${BRANCH}\n`);
      return result(128, "", "fatal: unable to access 'https://example.test': Could not resolve host");
    });
    let relaunched = 0;
    const watch = startBranchUpdateWatch({
      repoRoot: process.cwd(),
      runner: git.runner,
      send: () => undefined,
      relaunch: () => {
        relaunched += 1;
      },
      schedule: () => ({ cancel() {} }),
    });
    await watch.ready;
    await watch.apply();
    expect(relaunched).toBe(0);
    watch.stop();
  });
});

describe("branch update git checkout", () => {
  it("fast-forwards a real local branch without running pnpm", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-branch-update-"));
    try {
      const remote = path.join(root, "remote.git");
      const local = path.join(root, "local");
      const other = path.join(root, "other");
      git(root, ["init", "--bare", "-b", BRANCH, remote]);
      git(root, ["init", "-b", BRANCH, local]);
      configure(local);
      fs.writeFileSync(path.join(local, "readme.txt"), "one\n");
      git(local, ["add", "readme.txt"]);
      git(local, ["commit", "-m", "one"]);
      git(local, ["remote", "add", "origin", remote]);
      git(local, ["push", "origin", BRANCH]);
      git(root, ["clone", "--branch", BRANCH, remote, other]);
      configure(other);
      fs.writeFileSync(path.join(other, "readme.txt"), "two\n");
      git(other, ["add", "readme.txt"]);
      git(other, ["commit", "-m", "two"]);
      git(other, ["push", "origin", BRANCH]);

      const real = spawnCommandRunner(local);
      const runner: CommandRunner = {
        run(command, args, options) {
          if (command === "pnpm") return Promise.resolve(result(0));
          return real.run(command, args, options);
        },
      };
      const service = new BranchUpdateService(runner);
      const checked = await service.check();
      expect(checked.phase).toBe("behind");
      expect(checked.behind).toBe(1);
      expect(checked.branch).toBe(BRANCH);
      const applied = await service.apply();
      expect(applied.phase).toBe("restarting");
      const readme = fs.readFileSync(path.join(local, "readme.txt"), "utf8");
      expect(readme).toBe("two\n");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("update preload", () => {
  it("keeps the page bridge on the port and the update channel", () => {
    const preload = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/bootstrap/preload.ts"),
      "utf8",
    );
    expect(preload).toContain('window.postMessage("ef-port"');
    expect(preload).toContain("efHarnessUpdate");
    expect(preload).toContain("ef-update-apply");
    expect(preload).not.toContain("child_process");
    expect(preload).not.toContain('require("fs")');
  });

  it("captures stdout from a local process", async () => {
    const runner = spawnCommandRunner(process.cwd());
    const ran = await runner.run(process.execPath, ["-e", "process.stdout.write('ok')"]);
    expect(ran.code).toBe(0);
    expect(ran.stdout).toBe("ok");
  });
});

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

function configure(cwd: string): void {
  git(cwd, ["config", "user.email", "branch-update@example.com"]);
  git(cwd, ["config", "user.name", "Branch Update Test"]);
}

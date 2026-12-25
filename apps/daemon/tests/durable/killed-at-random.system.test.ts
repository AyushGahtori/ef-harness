// covers: AREA-DURABLE — bug gate: the backend is killed at 10 random moments and the project opens every time
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { RpcChannel, tempDir, uniquePipe } from "@ef-harness/test-kit";

// The bundle is what starts in seconds; without one, the unbundled build. A bundle older than the build is not trusted.
const DIST = fileURLToPath(new URL("../../dist/bootstrap/harnessd-main.js", import.meta.url));
const BUNDLE = fileURLToPath(new URL("../../dist-bundle/harnessd.mjs", import.meta.url));
const MAIN = fs.existsSync(BUNDLE) && fs.existsSync(DIST) && fs.statSync(BUNDLE).mtimeMs >= fs.statSync(DIST).mtimeMs ? BUNDLE : DIST;
const running: ChildProcess[] = [];

afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function start(profileDir: string, pipePath: string): Promise<{ child: ChildProcess; channel: RpcChannel }> {
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, EF_HARNESS_PROFILE: profileDir, EF_HARNESS_PIPE: pipePath, EF_HARNESS_IDLE_MS: "3600000", EF_HARNESS_PROBE_ON_STARTUP: "0", EF_STARTUP_TRACE: "1" },
    stdio: "ignore",
    windowsHide: true,
  });
  running.push(child);
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const channel = await RpcChannel.connect(pipePath);
      const token = fs.readFileSync(path.join(profileDir, "session.token"), "utf8").trim();
      await channel.request("session.hello", { token, protocol: "1.1", client: { name: "kill-test", version: "0" } });
      return { child, channel };
    } catch (error) {
      if (Date.now() > deadline) {
        // The backend never opened its pipe: say whether it is still running, and why it stopped.
        const log = path.join(profileDir, "logs", "harnessd.jsonl");
        const tail = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").slice(-12).join("\n") : "(no log)";
        throw new Error(`${String(error)}; backend pid ${String(child.pid)} exit ${String(child.exitCode)}\n${tail}`);
      }
      await sleep(100);
    }
  }
}

const exited = (child: ChildProcess): Promise<unknown> =>
  child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once("exit", resolve));

/** The backend's child processes, on Windows. */
function childrenOf(pid: number | undefined): string {
  if (process.platform !== "win32") return "";
  return spawnSync("powershell.exe", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "ParentProcessId=${String(pid)}" | ForEach-Object { "$($_.Name) since $($_.CreationDate.ToString('HH:mm:ss')): $($_.CommandLine)" }`], { encoding: "utf8", windowsHide: true, timeout: 30_000 }).stdout;
}

describe("a backend that is killed", () => {
  it(
    "opens the same project every time, after 10 kills at random moments",
    async () => {
      expect(fs.existsSync(MAIN), "run pnpm build first").toBe(true);
      const profileDir = tempDir("kill-profile");
      const workspaceDir = tempDir("kill-workspace");
      const pipePath = uniquePipe("kill");
      let live = await start(profileDir, pipePath);
      const created = (await live.channel.request("project.create", { workspaceDir, title: "Kill test" })) as { project: { projectId: string; workspaceDir: string } };

      for (let round = 0; round < 10; round += 1) {
        // Work is in flight when the process dies: the kill lands anywhere inside these calls.
        const busy = Promise.allSettled([
          live.channel.request("chat.send", { target: null, text: `message ${String(round)}`, clauses: [] }),
          live.channel.request("snapshot.get", {}),
          live.channel.request("project.open", { workspaceDir: created.project.workspaceDir }),
        ]);
        await sleep(Math.floor(Math.random() * 120));
        live.child.kill("SIGKILL");
        await exited(live.child);
        await busy;

        live = await start(profileDir, pipePath);
        const asked = Date.now();
        // While an answer is late: every 3 s, what processes the backend has and how far its trace got.
        const during: string[] = [];
        const watch = setInterval(() => {
          if (Date.now() - asked < 5_000) return;
          const traceNow = path.join(profileDir, "logs", "startup-trace.log");
          const last = fs.existsSync(traceNow) ? fs.readFileSync(traceNow, "utf8").trimEnd().split("\n").slice(-3).join(" | ") : "(no trace)";
          during.push(`${new Date().toISOString()} ${childrenOf(live.child.pid)} :: ${last}`);
        }, 3_000);
        const opened = (await live.channel.request("project.open", { workspaceDir: created.project.workspaceDir }).catch(async (error: unknown) => {
          // Say where the backend was when it did not answer: its log is in a profile the run deletes.
          const log = path.join(profileDir, "logs", "harnessd.jsonl");
          const traceFile = path.join(profileDir, "logs", "startup-trace.log");
          const trace = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8").split("\n").slice(-80).join("\n") : "(no trace)";
          const tail = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").slice(-40).join("\n") : "(no log)";
          // What it is waiting on: its own child processes, and whether it answers when asked again.
          const children = childrenOf(live.child.pid);
          const again = await live.channel.request("project.open", { workspaceDir: created.project.workspaceDir }).then(() => "answered", String);
          throw new Error(`after kill ${String(round + 1)}: ${String(error)}; asked again: ${again} after ${String(Date.now() - asked)} ms; backend exit ${String(live.child.exitCode)}\nchildren at the stall:\n${children}\n${tail}\nsteps:\n${trace}\nwhile waiting:\n${during.join("\n")}`);
        }).finally(() => clearInterval(watch))) as { project: { projectId: string } };
        expect(opened.project.projectId, `after kill ${String(round + 1)}`).toBe(created.project.projectId);
        await expect(live.channel.request("snapshot.get", {})).resolves.toMatchObject({ sections: expect.anything() });
      }
      live.child.kill("SIGKILL");
      await exited(live.child);
    },
    240_000,
  );
});

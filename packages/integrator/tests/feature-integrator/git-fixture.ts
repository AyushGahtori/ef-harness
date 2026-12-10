import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitRepo } from "@ef-harness/test-kit";
import { gitOk, revParse } from "../../src/feature-integrator/git.js";
import type { HttpMethod, IntegratorWiringNeed, SeamId, WiringKind } from "../../src/feature-integrator/types.js";

Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
});

export async function initRepo(): Promise<string> {
  try {
    return gitRepo("one-commit").dir;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("system tier only") && !message.includes("efhGitTemplates") && !message.includes("inject")) throw error;
  }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ef-fi-"));
  await gitOk({ repo, args: ["init", "-b", "main"] });
  return repo;
}

export function removeRepo(repo: string): void {
  fs.rmSync(repo, { recursive: true, force: true });
}

export async function commitAll(
  repo: string,
  branch: string,
  files: Readonly<Record<string, string>>,
  message: string,
  startAt?: string,
): Promise<string> {
  await gitOk({
    repo,
    args: startAt ? ["checkout", "-B", branch, startAt] : ["checkout", "-B", branch],
  });
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  }
  await gitOk({ repo, args: ["add", "--", ...Object.keys(files)] });
  await gitOk({ repo, args: ["commit", "-m", message] });
  return revParse(repo, "HEAD");
}

export async function pointRef(repo: string, ref: string, sha: string): Promise<void> {
  await gitOk({ repo, args: ["update-ref", ref, sha] });
}

export async function porcelain(repo: string): Promise<string> {
  return (await gitOk({ repo, args: ["status", "--porcelain"] })).stdout;
}

export function wiringNeed(input: {
  readonly kind: WiringKind;
  readonly path: string;
  readonly taskId: string;
  readonly component?: string | null;
  readonly method?: HttpMethod;
  readonly seamId?: SeamId | null;
  readonly effects?: IntegratorWiringNeed["effects"];
}): IntegratorWiringNeed {
  return {
    kind: input.kind,
    path: input.path,
    component: input.component ?? null,
    taskId: input.taskId,
    method: input.method ?? "GET",
    seamId: input.seamId ?? null,
    effects: input.effects ?? null,
  };
}

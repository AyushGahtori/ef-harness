import { execGit } from "@ef-harness/git-engine";

export async function readRepositoryHead(repoPath: string): Promise<string> {
  const result = await execGit({
    args: ["rev-parse", "HEAD"],
    cwd: repoPath,
    developerCheckout: false,
  });
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || "git rev-parse failed";
    throw new Error(detail);
  }
  return result.stdout.trim();
}

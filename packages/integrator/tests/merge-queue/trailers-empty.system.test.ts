// covers: a feature added after a build has no requirements of its own, and its merge must still be recognised
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { gitOk } from "../../src/merge-queue/git.js";
import { buildTrailers, parseEfTrailers, renderCommitMessage } from "../../src/merge-queue/trailers.js";

it("reads back a merge message that lists no requirements", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "ef-trailers-"));
  try {
    gitOk(repo, ["init", "--initial-branch=main"]);
    const trailers = buildTrailers({ featureId: "feat-added", taskIds: ["t1"], requirementIds: [], checkIds: ["c1"] });
    const message = renderCommitMessage(repo, "Merge feat-added into harness/integration", "A note", trailers);
    expect(parseEfTrailers(message)).toMatchObject({ feature: "feat-added", tasks: ["t1"], requirements: [] });
    expect(parseEfTrailers("Merge something by hand\n")).toBeNull();
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 60_000);

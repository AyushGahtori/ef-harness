// covers: what a fresh reviewer found: a wrong sign-in message, a page counted as wired, a lost build output
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { classifyCliFailure } from "../../src/connections/cli-structured-turn.js";
import { firstDayData } from "../../src/execution/first-day-data.js";
import { missingWiring } from "../../src/execution/merge-agent.js";

it("says 'Google moved your account' only for Google's own tool", () => {
  const said = { exitCode: 1, stdout: "", stderr: "Please migrate to another product." };
  expect(classifyCliFailure({ ...said, cliDisplayName: "Gemini CLI", loginCmd: "gemini" }).failureClass).toBe("auth_required");
  const other = classifyCliFailure({ exitCode: 1, stdout: "I will now migrate to the new schema", stderr: "", cliDisplayName: "Claude Code", loginCmd: "claude" });
  expect(other.failureClass).not.toBe("auth_required");
  expect(other.hint).not.toContain("Google");
});

it("does not take a used helper for a page that can be opened", () => {
  const need = { kind: "route" as const, path: "/tasks", symbol: "TasksPage", featureId: "F", files: ["src/tasks/format.ts", "src/tasks/tasks-page.tsx"] };
  expect(missingWiring('import { formatDate } from "./tasks/format";\nformatDate();', [need])).toHaveLength(1);
  expect(missingWiring('import Tasks from "./tasks/tasks-page";\nrender(<Tasks />);', [need])).toHaveLength(0);
});

it("keeps what the build made, whatever its folder is called", () => {
  const root = tempDir("ef-build-output");
  const day = firstDayData(root);
  fs.writeFileSync(path.join(root, "bundle.js"), "built");
  day.adopt();
  fs.writeFileSync(path.join(root, "app.db"), "saved");
  day.restore();
  expect(fs.readdirSync(root)).toEqual(["bundle.js"]);
});

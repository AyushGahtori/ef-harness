// covers: AREA-CONN — finding an installed CLI
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { resolveCliBinary } from "../../src/connections/cli-command-catalog.js";

describe("an installed CLI", () => {
  it("is found on the path, and passes over what cannot be started", async () => {
    const root = tempDir("cli path");
    const put = (dir: string, name: string, mode = 0o755) => {
      const file = path.join(root, dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "", { mode });
      return file;
    };
    const search = ["one", "missing", "two"].map((dir) => path.join(root, dir)).join(path.delimiter);
    fs.mkdirSync(path.join(root, "one", "agy"), { recursive: true });
    expect(await resolveCliBinary(["agy"], search)).toBeNull();
    if (process.platform === "win32") {
      put("one", "tool");
      const cmd = put("one", "tool.cmd");
      expect((await resolveCliBinary(["tool"], search))?.toLowerCase()).toBe(cmd.toLowerCase());
      const exe = put("two", "tool.exe");
      expect((await resolveCliBinary(["tool"], `${search};relative`))?.toLowerCase()).toBe(exe.toLowerCase());
      return;
    }
    put("one", "tool", 0o644);
    const tool = put("two", "tool");
    expect(await resolveCliBinary(["none", "tool"], search)).toBe(tool);
  });
});

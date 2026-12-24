// covers: AREA-IPC — a backend started from PowerShell 7 can still lock its token file
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SessionTokenStore } from "../../src/transport/index.js";

describe("Windows PowerShell started from PowerShell 7", () => {
  // PowerShell 7 hands down a PSModulePath with its own modules first. A module of the same name that Windows
  // PowerShell cannot load stands for them.
  it.runIf(process.platform === "win32")("locks the token file whatever module path it was handed", async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ef-psmodules-"));
    const before = process.env.PSModulePath;
    try {
      const broken = path.join(root, "modules", "Microsoft.PowerShell.Security");
      await fs.promises.mkdir(broken, { recursive: true });
      await fs.promises.writeFile(path.join(broken, "Microsoft.PowerShell.Security.psd1"), "@{ ModuleVersion = '99.0'; RootModule = 'missing.dll'; CmdletsToExport = @('Get-Acl', 'Set-Acl') }\n");
      process.env.PSModulePath = path.join(root, "modules");
      const store = new SessionTokenStore({ directory: root });
      await expect(store.start()).resolves.toMatch(/^[0-9a-f]{64}$/);
      store.close();
    } finally {
      process.env.PSModulePath = before;
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

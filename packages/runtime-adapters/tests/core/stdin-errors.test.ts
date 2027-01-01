// covers: AREA-RUNTIME — a program that ends while EF writes to it does not end EF's backend
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { repoRoot } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { StdioJsonRpcPeer } from "../../src/codex/jsonrpc.js";

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "tests") return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("writing to a program that has just ended", () => {
  it("rejects the request and raises nothing", async () => {
    const stdin = new PassThrough();
    let exit: (code: number | null) => void = () => undefined;
    const peer = new StdioJsonRpcPeer(
      { pid: 1, stdin, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => undefined, onExit: (listener) => (exit = listener), exited: new Promise(() => undefined) },
      { onNotification: () => undefined, onServerRequest: () => undefined, onProtocolError: () => undefined } as never,
    );
    const asked = peer.request("initialize", {});
    expect(() => stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))).not.toThrow();
    exit(1);
    await expect(asked).rejects.toThrow("codex process exited");
  });

  it("is listened for in every file that writes to a program", () => {
    const root = repoRoot();
    const packages = fs.readdirSync(path.join(root, "packages")).map((name) => path.join(root, "packages", name, "src"));
    const deaf = [path.join(root, "apps/daemon/src"), ...packages.filter((dir) => fs.existsSync(dir))]
      .flatMap(sources)
      .filter((file) => {
        const text = fs.readFileSync(file, "utf8");
        return /(?<!process\.)stdin[?!]?\.(?:write|end)\(/.test(text) && !/stdin[?!]?\.(?:on|once)\("error"/.test(text);
      })
      .map((file) => path.relative(root, file).replaceAll("\\", "/"));
    // This one only closes the input; its transport (acp/transport.ts) listens on the same stream.
    expect(deaf).toEqual(["packages/runtime-adapters/src/acp/adapter.ts"]);
  });
});

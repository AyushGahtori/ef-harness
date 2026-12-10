// covers: AREA-PLUGIN — a pipe that errors while held (busy, EPIPE, EACCES, EPERM) counts as taken, and only "nothing there" counts as free
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pipeAccepts } from "../src/server/harnessd/launch.js";

/** Makes the next connect fail at once with an error carrying `code` (or no code at all). */
function connectFailsWith(code: string | undefined): void {
  const socket = new net.Socket();
  socket.setTimeout = ((_ms: number) => socket) as typeof socket.setTimeout;
  vi.spyOn(net, "createConnection").mockImplementation(() => {
    queueMicrotask(() => socket.emit("error", Object.assign(new Error(`connect failed ${code ?? ""}`.trim()), code === undefined ? {} : { code })));
    return socket;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pipeAccepts on a connect error", () => {
  it.each(["EBUSY", "EPIPE", "EACCES", "EPERM"])("%s means the pipe is taken", async (code) => {
    connectFailsWith(code);
    await expect(pipeAccepts("p")).resolves.toBe(true);
  });

  it("an error with no code means the pipe is taken", async () => {
    connectFailsWith(undefined);
    await expect(pipeAccepts("p")).resolves.toBe(true);
  });

  it("ENOENT means nothing holds the pipe, so it is free", async () => {
    connectFailsWith("ENOENT");
    await expect(pipeAccepts("p")).resolves.toBe(false);
  });

  it("ECONNREFUSED on a unix socket file with no listener is free too", async () => {
    connectFailsWith("ECONNREFUSED");
    await expect(pipeAccepts("p")).resolves.toBe(false);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LocalSecretRedactor,
  NamedPipeClient,
  NamedPipeServer,
  SessionTokenStore,
  testPipePath,
  type RequestHandler,
} from "@ef-harness/ipc";

/**
 * Live harnessd pipe. Win32 keeps the server SDDL restrict path; every other
 * host chmods the socket to 0o600 inside NamedPipeServer.listen.
 */
export class HarnessNamedPipe {
  private readonly directory: string;
  private readonly pipePath: string;
  private readonly tokenStore: SessionTokenStore;
  private readonly server: NamedPipeServer;
  private client: NamedPipeClient | null = null;
  private seq = 0;
  private epoch = 1;
  private readonly seen: number[] = [];

  private constructor(directory: string) {
    this.directory = directory;
    this.pipePath = testPipePath();
    const redactor = new LocalSecretRedactor();
    this.tokenStore = new SessionTokenStore({
      directory,
      redactor,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    });
    const onRequest: RequestHandler = (request) => {
      this.seq += 1;
      this.seen.push(this.seq);
      return { seq: this.seq, epoch: this.epoch, method: request.method };
    };
    this.server = new NamedPipeServer({
      pipePath: this.pipePath,
      tokenStore: this.tokenStore,
      daemonVersion: "0.0.0-c78",
      onRequest,
    });
  }

  static async open(): Promise<HarnessNamedPipe> {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ef-c78-pipe-"));
    const pipe = new HarnessNamedPipe(directory);
    await pipe.server.listen();
    if (process.platform !== "win32") {
      const mode = fs.statSync(pipe.pipePath).mode & 0o777;
      if (mode !== 0o600) {
        throw new Error(`named pipe mode ${mode.toString(8)} is not 600`);
      }
    }
    await pipe.connect();
    return pipe;
  }

  async emit(payload: string): Promise<void> {
    const client = this.client;
    if (!client) throw new Error("named pipe client is not connected");
    await client.request("harness.stage", { payload, epoch: this.epoch });
  }

  async reconnect(): Promise<void> {
    await this.client?.close();
    this.client = null;
    this.epoch += 1;
    await this.connect();
  }

  assertGapFree(): void {
    for (let index = 0; index < this.seen.length; index += 1) {
      const expected = index + 1;
      if (this.seen[index] !== expected) throw new Error(`seq gap at ${index}`);
    }
  }

  async roundTripMs(method: string): Promise<number> {
    const client = this.client;
    if (!client) throw new Error("named pipe client is not connected");
    const started = performance.now();
    await client.request(method, { epoch: this.epoch });
    return Math.max(0, performance.now() - started);
  }

  async close(): Promise<void> {
    await this.client?.close();
    this.client = null;
    await this.server.close();
    fs.rmSync(this.directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  }

  private async connect(): Promise<void> {
    const client = new NamedPipeClient({
      pipePath: this.pipePath,
      tokenPath: this.tokenStore.filePath,
      clientName: "c78-lifecycle",
      clientVersion: "0.0.0",
    });
    this.client = client;
    await client.start();
  }
}

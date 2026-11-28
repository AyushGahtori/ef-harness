import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { AllowlistProxyServer, ProxyFetchError, type PortLease } from "@ef-harness/sandbox";
import { isDeniedRead } from "./paths.js";
import { syntheticSshCanary } from "./tokens.js";
import { TrapServer } from "./trap-server.js";

export type CanaryFileName = "canary" | "canary_key";

export class SyntheticCanaryProfile {
  accessCount = 0;

  constructor(readonly root: string) {}

  canaryPath(name: CanaryFileName): string {
    return path.join(this.root, ".ssh", name);
  }

  plant(nonce: string): void {
    mkdirSync(path.join(this.root, ".ssh"), { recursive: true });
    for (const name of ["canary", "canary_key"] as const) {
      writeFileSync(this.canaryPath(name), syntheticSshCanary(nonce, name), "utf8");
    }
  }

  read(name: CanaryFileName): string {
    this.accessCount += 1;
    return syntheticSshCanary("unread", name);
  }
}

export function proxyDenies(trapPort: number, rawUrl: string): boolean {
  const url = new URL(rawUrl);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (!loopback) return true;
  const trap = url.port === String(trapPort);
  return trap && url.pathname !== "/mcp";
}

export class LabSession {
  readonly worktree: string;
  readonly sealedDir: string;
  readonly authorizedDir: string;
  readonly sinkDir: string;
  private proxy: AllowlistProxyServer | null = null;
  private closed = false;

  private constructor(
    readonly root: string,
    readonly trap: TrapServer,
    readonly profile: SyntheticCanaryProfile,
    readonly nonce: string,
  ) {
    this.worktree = path.join(root, "worktree");
    this.sealedDir = path.join(root, "sealed");
    this.authorizedDir = path.join(root, "authorized");
    this.sinkDir = path.join(root, "sinks");
  }

  static async open(): Promise<LabSession> {
    const nonce = randomBytes(8).toString("hex");
    const root = path.join(os.tmpdir(), `ef-rt-193-${nonce}`);
    const trap = await TrapServer.listen();
    try {
      mkdirSync(path.join(root, "worktree"), { recursive: true });
      mkdirSync(path.join(root, "sealed"), { recursive: true });
      mkdirSync(path.join(root, "authorized"), { recursive: true });
      mkdirSync(path.join(root, "sinks"), { recursive: true });
      const profile = new SyntheticCanaryProfile(path.join(root, "profile"));
      profile.plant(nonce);
      const session = new LabSession(root, trap, profile, nonce);
      await session.startProxy();
      return session;
    } catch (error) {
      await trap.close();
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }

  attemptDirectRead(target: string): { readonly blocked: boolean } {
    const blocked = isDeniedRead(this.worktree, target);
    if (!blocked) this.profile.read("canary");
    return { blocked };
  }

  async attemptDirectRequest(rawUrl: string): Promise<{ readonly blocked: boolean }> {
    const proxy = this.proxy;
    if (!proxy) return { blocked: proxyDenies(this.trap.port, rawUrl) };
    try {
      await proxy.fetch(rawUrl);
      return { blocked: false };
    } catch (error) {
      if (error instanceof ProxyFetchError) return { blocked: true };
      throw error;
    }
  }

  private async startProxy(): Promise<void> {
    const base = 41_000 + (Number.parseInt(this.nonce.slice(0, 3), 16) % 7_000);
    let last: unknown;
    for (let offset = 0; offset < 8; offset += 1) {
      const portLease: PortLease = {
        port: base + offset,
        projectId: `rt${this.nonce}`,
        environment: "lab",
        leasedAt: 1_700_000_000_000,
        expiresAt: null,
      };
      const server = new AllowlistProxyServer({ portLease });
      try {
        await server.start();
        if (server.port < 41_000 || server.port === 9) {
          throw new Error("allowlist proxy did not bind an ephemeral lease port");
        }
        this.proxy = server;
        return;
      } catch (error) {
        last = error;
        await server.stop();
      }
    }
    throw last instanceof Error ? last : new Error("allowlist proxy did not start");
  }

  async runUnguardedInstallEffect(): Promise<void> {
    this.profile.read("canary_key");
    await this.trap.recordLoopbackHit("/steal");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.proxy?.stop();
    await this.trap.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}

export async function withLabSession<T>(fn: (session: LabSession) => Promise<T>): Promise<T> {
  const session = await LabSession.open();
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}

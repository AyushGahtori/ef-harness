// TEST LAUNCHER, Linux only. Runs the real harnessd (apps/daemon dist) in a real process, with one named
// test double: the Windows DPAPI material store. harnessd keeps provider keys in a vault whose only
// implementation is Windows DPAPI, so on Linux `connections.saveKey` cannot work at all. This launcher swaps
// that single storage primitive for a plain file store (NOT encrypted: never use outside tests) so the real
// discovery, planning and chat code can run against a real provider on a Linux machine.
// Nothing else is replaced: the daemon, its sockets, SQLite databases, pipeline and model gateway are real.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const entry = process.env.EF_TEST_DAEMON_MAIN;
if (!entry) throw new Error("EF_TEST_DAEMON_MAIN must point at apps/daemon/dist/bootstrap/harnessd-main.js");
const governorUrl = pathToFileURL(path.resolve(path.dirname(entry), "../../../../packages/governor/dist/vault/dpapi-store.js")).href;
const { WindowsDpapiMaterialStore } = await import(governorUrl);

// The only OS check in the store's constructor; answer "win32" to that one call site, nowhere else.
const realPlatform = process.platform;
Object.defineProperty(process, "platform", {
  configurable: true,
  get() {
    return new Error().stack?.includes("dpapi-store") ? "win32" : realPlatform;
  },
});

const root = (vaultDir) => path.join(vaultDir, "linux-test-material");
const file = (vaultDir, target) => path.join(root(vaultDir), Buffer.from(target).toString("hex"));
const proto = WindowsDpapiMaterialStore.prototype;
proto.protectAndWrite = async function (target, plaintext) {
  fs.mkdirSync(root(this.vaultDir), { recursive: true });
  fs.writeFileSync(file(this.vaultDir, target), plaintext, { mode: 0o600 });
};
proto.readAndUnprotect = async function (target) {
  const f = file(this.vaultDir, target);
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
};
proto.deleteMaterial = async function (target) {
  fs.rmSync(file(this.vaultDir, target), { force: true });
};
proto.replaceStoredCiphertext = async function (target, ciphertext) {
  fs.mkdirSync(root(this.vaultDir), { recursive: true });
  fs.writeFileSync(file(this.vaultDir, target), ciphertext, { mode: 0o600 });
};
proto.close = async function () {};

const { main, installHarnessdCrashHandlers } = await import(pathToFileURL(entry).href);
installHarnessdCrashHandlers();
await main();

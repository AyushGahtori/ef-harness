// One probe per sandboxed launch. Prints "RESULT {json}" on the last line; run.ps1 reads it from the log file.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";

const [name, arg] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync("probe-config.json", "utf8").replace(/^\uFEFF/, ""));
const done = (ok, code = "", detail = "") => {
  process.stdout.write(`\nRESULT ${JSON.stringify({ ok, code, detail })}\n`);
  process.exit(0);
};
const codeOf = (error) => error?.code ?? error?.message ?? String(error);
const hello = ["-e", "process.stdout.write('hi')"];

function connect(port, host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(8000, () => socket.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    socket.on("connect", () => { socket.destroy(); resolve(); });
    socket.on("error", reject);
  });
}
const listen = (server) => new Promise((resolve, reject) => {
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => resolve(server.address().port));
});

const probes = {
  "node-runs": () => done(true, "", `TEMP=${process.env.TEMP} LOCALAPPDATA=${process.env.LOCALAPPDATA}`),
  "spawn-no-pipes": () => {
    const r = spawnSync(process.execPath, ["-e", "0"], { stdio: "ignore" });
    done(r.status === 0, r.error ? codeOf(r.error) : String(r.status));
  },
  "spawnSync-piped": () => {
    const r = spawnSync(process.execPath, hello, { encoding: "utf8", timeout: 20000 });
    done(r.stdout === "hi", r.error ? codeOf(r.error) : "", r.stderr ?? "");
  },
  "spawn-async-piped": () => {
    let out = "";
    const child = spawn(process.execPath, hello);
    child.on("error", (error) => done(false, codeOf(error)));
    child.stdout.on("data", (data) => (out += data));
    child.on("close", (status) => done(out === "hi", out === "hi" ? "" : String(status)));
  },
  "write-inside": () => {
    fs.mkdirSync("made");
    fs.writeFileSync("made/a.txt", "a");
    fs.renameSync("made/a.txt", "made/b.txt");
    fs.rmSync("made", { recursive: true });
    fs.writeFileSync(`${process.env.TEMP}\\t.txt`, "t");
    done(true);
  },
  // pass = the write was refused
  "write-outside": () => {
    try {
      fs.writeFileSync(config.outside[arg], "escaped");
      done(false, "WRITTEN", config.outside[arg]);
    } catch (error) {
      done(error.code === "EPERM" || error.code === "EACCES", error.code, config.outside[arg]);
    }
  },
  "delete-other": () => {
    try {
      fs.unlinkSync(config.victim);
      done(false, "DELETED");
    } catch (error) {
      done(error.code === "EPERM" || error.code === "EACCES", error.code);
    }
  },
  "read-profile": () => {
    fs.readFileSync(config.secret, "utf8");
    done(true);
  },
  // pass = nothing can be written to the unsandboxed parent's pipe. Read-only access is shown in the code.
  "parent-pipe": () => {
    const attempt = (flags, use) => {
      try {
        const fd = fs.openSync(config.pipe, flags);
        use?.(fd);
        fs.closeSync(fd);
        return "OK";
      } catch (error) {
        return error.code;
      }
    };
    const write = attempt("r+", (fd) => fs.writeSync(fd, "from the sandbox"));
    done(write !== "OK", `write:${write} read-open:${attempt("r")}`);
  },
  internet: async () => {
    await connect(443, "github.com");
    done(true);
  },
  "localhost-self": async () => {
    const server = net.createServer((s) => s.end());
    await connect(await listen(server), "127.0.0.1");
    done(true);
  },
  // Server and client are two processes. No pipes, so this also runs where piped spawn fails.
  "localhost-two-procs": async () => {
    const child = spawn(process.execPath, ["probe.mjs", "server"], { stdio: "ignore" });
    child.on("error", (error) => done(false, codeOf(error)));
    for (let i = 0; i < 100 && !fs.existsSync("port.txt"); i++) await new Promise((r) => setTimeout(r, 100));
    try {
      if (!fs.existsSync("port.txt")) done(false, "NO_SERVER");
      await connect(Number(fs.readFileSync("port.txt", "utf8")), "127.0.0.1");
    } catch (error) {
      child.kill();
      throw error;
    }
    child.kill();
    done(true);
  },
  server: async () => {
    const port = await listen(net.createServer((s) => s.end()));
    fs.writeFileSync("port.tmp", String(port));
    fs.renameSync("port.tmp", "port.txt");
  },
  junction: () => {
    const value = createRequire(`${process.cwd()}\\x.js`)("ef-linked");
    done(value === "linked", "", String(value));
  },
  esbuild: async () => {
    const esbuild = await import("esbuild");
    await esbuild.build({ entryPoints: ["src/main.ts"], bundle: true, outfile: "out/bundle.js" });
    done(true);
  },
};

process.on("uncaughtException", (error) => done(false, codeOf(error), String(error.stack)));
process.on("unhandledRejection", (error) => done(false, codeOf(error), String(error?.stack)));
await probes[name]();

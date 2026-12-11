// covers: AREA-CONTRACTS — telemetry: redaction, secret scanning, HMAC, rotating sink, tracer, structured logger
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessTelemetry } from "../../src/telemetry/create.js";
import { SecretRedactor, scanForSecrets } from "../../src/telemetry/redactor.js";
import { RotatingJsonlSink } from "../../src/telemetry/sink.js";
import { LocalTracer } from "../../src/telemetry/tracer.js";
import { StructuredLogger, UNSET_SPAN_ID, UNSET_TRACE_ID } from "../../src/telemetry/logger.js";
import { entropySample, fakeJwt, memorySink, pemBlock, pemHeader, prefixes, repeatAlphabet, secretForms, tempDir, upperAlphabet } from "./helpers.js";
import { clearMachineKeyCache, computeSecretHmac, machineKeyPath } from "../../src/telemetry/hmac.js";
import type { CompletedSpan, LogSink } from "../../src/telemetry/types.js";
import { type DiskWarning } from "../../src/telemetry/index.js";
import { SECRET_LABEL } from "../../src/telemetry/patterns.js";

describe("canary-zero-leak", () => {
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("canary zero leak", () => {
  it("keeps generated secrets out of jsonl logs and span attributes in every encoding", () => {
    const directory = tempDir("canary");
    directories.push(directory);
    const redactor = new SecretRedactor();
    const secrets = Array.from({ length: 8 }, (_unused, index) => generatedSecret(index));
    for (const [index, secret] of secrets.entries()) {
      redactor.register(`CANARY_${index}`, secret);
    }
    const logSink = new RotatingJsonlSink({
      directory,
      redactor,
      clock: () => new Date("2026-05-01T00:00:00.000Z"),
    });
    const traceDirectory = path.join(directory, "traces");
    const traceSink = new RotatingJsonlSink({
      directory: traceDirectory,
      prefix: "efharness-trace",
      redactor,
      clock: () => new Date("2026-05-01T00:00:00.000Z"),
    });
    const tracer = new LocalTracer({ redactor, sink: traceSink });
    const logger = new StructuredLogger({
      component: "harnessd",
      sink: logSink,
      redactor,
      tracer,
      level: "debug",
    });

    for (const secret of secrets) {
      const forms = secretForms(secret);
      const error = new Error(`failed ${secret}`);
      error.stack = `Error: failed ${secret}\n    at run (file.js:1:1)`;
      error.cause = new Error(forms[1] ?? secret);
      logger.info("canary", { secret, forms, error });
      const stream = redactor.openStream();
      const streamed = stream.push(secret.slice(0, 20)) + stream.push(secret.slice(20)) + stream.flush();
      expect(streamed).not.toContain(secret);
      const span = tracer.startModelCall({
        taskId: "T1",
        attemptId: "A1",
        cost: 1,
        outcome: secret,
        attributes: { blob: forms.join(" ") },
      });
      span.recordException(error);
      span.end("error");
    }
    logger.flush();
    tracer.close();
    traceSink.close();
    logSink.close();

    const dumped = readTree(directory);
    for (const secret of secrets) {
      for (const form of secretForms(secret)) {
        expect(dumped).not.toContain(form);
      }
    }
    expect(dumped).toContain("[REDACTED:CANARY_0]");
    expect(dumped).toContain("\"taskId\":\"T1\"");
    expect(dumped).toContain("\"attemptId\":\"A1\"");
  });

  it("wires the factory onto local files with no network client in the telemetry sources", () => {
    const directory = tempDir("factory");
    directories.push(directory);
    const secret = "FactorySecretValue";
    const telemetry = createHarnessTelemetry({
      component: "harnessd",
      directory,
      level: "debug",
    });
    telemetry.redactor.register("FACTORY", secret);
    telemetry.tracer.startTransaction("tx").run(() => {
      telemetry.logger.info(`hello ${secret}`, { secret });
    });
    telemetry.close();
    const dumped = readTree(directory);
    expect(dumped).not.toContain(secret);
    expect(dumped).toContain("[REDACTED:FACTORY]");
    expect(dumped).toContain("\"component\":\"harnessd\"");

    const sourceDir = path.resolve(import.meta.dirname, "../../src/telemetry");
    const banned = ["node:http", "node:https", "node:net", "node:dns", "node:tls", "undici"];
    for (const name of fs.readdirSync(sourceDir)) {
      if (!name.endsWith(".ts")) continue;
      const text = fs.readFileSync(path.join(sourceDir, name), "utf8");
      for (const spec of banned) {
        expect(text.includes(`"${spec}"`) || text.includes(`'${spec}'`)).toBe(false);
      }
      expect(text.includes("fetch(")).toBe(false);
    }
  });
});

function generatedSecret(index: number): string {
  return `v${index}/${repeatAlphabet(24, "aB3xQ9mN7pL2wR8k")}+${index}=`;
}

function readTree(directory: string): string {
  if (!fs.existsSync(directory)) return "";
  const parts: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) parts.push(readTree(full));
    else if (entry.isFile()) parts.push(fs.readFileSync(full, "utf8"));
  }
  return parts.join("");
}
});

describe("hmac", () => {
const secret = "VaultSecretValue99";
const directories: string[] = [];

afterEach(() => {
  clearMachineKeyCache();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("computeSecretHmac", () => {
  it("returns a stable non-reversible sha256 fingerprint", () => {
    const key = Buffer.from("machine-key-machine-key-machine!!");
    const first = computeSecretHmac(secret, { key });
    const second = computeSecretHmac(secret, { key });
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(secret);
    expect(computeSecretHmac("other-secret-value", { key })).not.toBe(first);
    expect(computeSecretHmac(secret, { key: Buffer.from("different-key-different-key!!!!") })).not.toBe(
      first,
    );
  });

  it("creates and reuses a local per-machine key without storing the secret", () => {
    const directory = tempDir("hmac");
    directories.push(directory);
    const first = computeSecretHmac(secret, { directory });
    const second = computeSecretHmac(secret, { directory });
    const file = machineKeyPath(directory);
    const stored = fs.readFileSync(file);
    expect(second).toBe(first);
    expect(stored.byteLength).toBeGreaterThanOrEqual(32);
    expect(stored.toString("utf8")).not.toContain(secret);
    expect(first).not.toContain(secret);
    clearMachineKeyCache();
    expect(computeSecretHmac(secret, { directory })).toBe(first);
  });
});
});

describe("local-tracer", () => {
describe("LocalTracer", () => {
  it("preserves parent and child links for transactions, attempts, model calls, tools, git, and verification", () => {
    const sink = memorySink();
    const tracer = new LocalTracer({ redactor: new SecretRedactor(), sink });
    const transaction = tracer.startTransaction("coord");
    transaction.run(() => {
      const attempt = tracer.startAttempt("try", { attemptId: "A1", taskId: "T1" });
      attempt.run(() => {
        const model = tracer.startModelCall({
          taskId: "T1",
          attemptId: "A1",
          cost: 5,
          outcome: "ok",
          model: "local",
        });
        model.run(() => {
          tracer.startToolCall("npm test").end("ok");
          tracer.startGitOperation("commit").end("ok");
        });
        model.end("ok");
        tracer.startVerification("gate").end("ok");
      });
      attempt.end("ok");
    });
    transaction.end("ok");

    const spans = parseSpans(sink.lines);
    expect(spans).toHaveLength(6);
    const byKind = new Map(spans.map((span) => [span.kind, span]));
    const tx = byKind.get("transaction");
    const attempt = byKind.get("attempt");
    const model = byKind.get("model_call");
    const tool = byKind.get("tool_call");
    const git = byKind.get("git");
    const verification = byKind.get("verification");
    expect(tx?.parentSpanId).toBeNull();
    expect(attempt?.parentSpanId).toBe(tx?.spanId);
    expect(model?.parentSpanId).toBe(attempt?.spanId);
    expect(tool?.parentSpanId).toBe(model?.spanId);
    expect(git?.parentSpanId).toBe(model?.spanId);
    expect(verification?.parentSpanId).toBe(attempt?.spanId);
    expect(model?.attributes.taskId).toBe("T1");
    expect(model?.attributes.attemptId).toBe("A1");
    expect(model?.attributes.cost).toBe(5);
    expect(model?.attributes.outcome).toBe("ok");
    expect(model?.traceId).toBe(tx?.traceId);
    for (const span of spans) {
      expect(span.durationMs).toBeGreaterThanOrEqual(0);
      expect(span.endMs).toBeGreaterThanOrEqual(span.startMs);
    }
    expect(tracer.traceSpans(tx?.traceId ?? "").map((span) => span.kind).sort()).toEqual(
      ["attempt", "git", "model_call", "tool_call", "transaction", "verification"].sort(),
    );
  });

  it("keeps durations positive when the wall clock jumps backward", () => {
    let monotonic = 100;
    let wall = 10_000;
    const sink = memorySink();
    const tracer = new LocalTracer({
      redactor: new SecretRedactor(),
      sink,
      monotonicNow: () => monotonic,
      wallNow: () => wall,
    });
    const span = tracer.startSpan("transaction", { kind: "transaction" });
    monotonic = 104;
    wall = 50;
    span.end("ok");
    expect(span.span.durationMs).toBe(4);
    expect(span.span.startMs).toBe(100);
    expect(span.span.endMs).toBe(104);
    expect(span.span.startEpochMs).toBe(10_000);
    expect(span.span.endEpochMs).toBe(50);
    expect(span.span.durationMs).toBeGreaterThan(0);

    monotonic = 200;
    const backward = tracer.startVerification("clock");
    monotonic = 190;
    backward.end("ok");
    expect(backward.span.durationMs).toBe(0);
  });

  it("stores a bounded redacted ring and drops secrets from span attributes", () => {
    const secret = "SpanAttributeSecret";
    const redactor = new SecretRedactor();
    redactor.register("SPAN", secret);
    const sink = memorySink();
    const tracer = new LocalTracer({ redactor, sink, ringCapacity: 2 });
    for (let index = 0; index < 3; index += 1) {
      const span = tracer.startToolCall(`tool-${index}`, { output: index === 2 ? secret : "ok" });
      if (index === 2) span.recordException(new Error(`boom ${secret}`));
      span.end(index === 2 ? "error" : "ok");
    }
    const recent = tracer.recentSpans();
    expect(recent).toHaveLength(2);
    expect(recent.map((span) => span.name)).toEqual(["tool-1", "tool-2"]);
    const dumped = `${JSON.stringify(recent)}\n${sink.lines.join("")}`;
    expect(dumped).not.toContain(secret);
    expect(dumped).toContain("[REDACTED:SPAN]");
    const failed = recent[1];
    expect(failed?.status).toBe("error");
    expect(JSON.stringify(failed?.events)).not.toContain(secret);
  });

  it("ends open spans on close and records them once", () => {
    const sink = memorySink();
    const tracer = new LocalTracer({ redactor: new SecretRedactor(), sink });
    const span = tracer.startTransaction("open");
    tracer.close();
    expect(span.span.status).toBe("error");
    expect(span.span.attributes.endReason).toBe("process_shutdown");
    expect(parseSpans(sink.lines)).toHaveLength(1);
    span.end("ok");
    expect(parseSpans(sink.lines)).toHaveLength(1);
  });

  it("records a transaction in under 0.5 ms after warmup", () => {
    const sink = memorySink();
    const tracer = new LocalTracer({ redactor: new SecretRedactor(), sink, ringCapacity: 8 });
    for (let index = 0; index < 200; index += 1) {
      tracer.startSpan("transaction", { kind: "transaction" }).end("ok");
    }
    const samples = 2000;
    const started = performance.now();
    for (let index = 0; index < samples; index += 1) {
      tracer.startSpan("transaction", { kind: "transaction" }).end("ok");
    }
    const average = (performance.now() - started) / samples;
    expect(average).toBeLessThan(0.5);
  });
});

function parseSpans(lines: readonly string[]): CompletedSpan[] {
  return lines.filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as CompletedSpan);
}
});

describe("rotating-sink", () => {
const directories: string[] = [];
const sinks: RotatingJsonlSink[] = [];

afterEach(() => {
  for (const sink of sinks.splice(0)) sink.close();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("RotatingJsonlSink", () => {
  it("rotates when the file crosses the size limit and when the utc day changes", () => {
    const directory = trackDir("rotate");
    let now = new Date("2026-06-01T12:00:00.000Z");
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor: new SecretRedactor(),
        maxBytes: 80,
        clock: () => now,
      }),
    );
    sink.write(`${"a".repeat(60)}\n`, true);
    sink.write(`${"b".repeat(60)}\n`, true);
    now = new Date("2026-06-02T00:00:01.000Z");
    sink.write("day-two\n", true);
    const dayOne = fs.readdirSync(directory).filter((name) => name.startsWith("efharness-2026-06-01"));
    expect(dayOne.length).toBeGreaterThan(1);
    const combined = dayOne
      .map((name) => fs.readFileSync(path.join(directory, name), "utf8"))
      .join("");
    expect(combined).toContain("aaa");
    expect(combined).toContain("bbb");
    const dayTwo = fs.readFileSync(path.join(directory, "efharness-2026-06-02.jsonl"), "utf8");
    expect(dayTwo).toContain("day-two");
    expect(dayTwo).not.toContain("aaa");
  });

  it("prunes closed files older than 14 days and skips the open target", () => {
    const directory = trackDir("prune");
    fs.writeFileSync(path.join(directory, "efharness-2010-01-01.jsonl"), "old\n");
    fs.writeFileSync(path.join(directory, "efharness-2025-12-17.jsonl"), "too-old\n");
    fs.writeFileSync(path.join(directory, "efharness-2025-12-18.jsonl"), "exactly-fourteen\n");
    fs.writeFileSync(path.join(directory, "notes.jsonl"), "keep-notes\n");
    fs.writeFileSync(path.join(directory, "efharness-2010-01-01.txt"), "keep-txt\n");
    const undated = path.join(directory, "efharness-rotated.jsonl");
    fs.writeFileSync(undated, "undated\n");
    const ancient = new Date("2010-01-01T00:00:00.000Z");
    fs.utimesSync(undated, ancient, ancient);
    let now = new Date("2010-01-02T00:00:00.000Z");
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor: new SecretRedactor(),
        maxBytes: 1024 * 1024,
        clock: () => now,
      }),
    );
    sink.write("active-line\n", true);
    now = new Date("2026-01-01T00:00:00.000Z");
    sink.prune();
    expect(fs.existsSync(path.join(directory, "efharness-2010-01-02.jsonl"))).toBe(true);
    expect(fs.readFileSync(path.join(directory, "efharness-2010-01-02.jsonl"), "utf8")).toContain(
      "active-line",
    );
    expect(fs.existsSync(path.join(directory, "efharness-2010-01-01.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(directory, "efharness-2025-12-17.jsonl"))).toBe(false);
    expect(fs.existsSync(path.join(directory, "efharness-2025-12-18.jsonl"))).toBe(true);
    expect(fs.existsSync(undated)).toBe(false);
    expect(fs.readFileSync(path.join(directory, "notes.jsonl"), "utf8")).toContain("keep-notes");
    expect(fs.readFileSync(path.join(directory, "efharness-2010-01-01.txt"), "utf8")).toContain("keep-txt");
  });

  it("survives a persistent EPERM rename and a rename that succeeds after EBUSY", () => {
    const blocked = trackDir("eperm");
    const warnings: DiskWarning[] = [];
    const blockedSink = track(
      new RotatingJsonlSink({
        directory: blocked,
        redactor: new SecretRedactor(),
        maxBytes: 40,
        clock: () => new Date("2026-06-01T00:00:00.000Z"),
        onDiskWarning: (warning) => warnings.push(warning),
        renameImpl: () => {
          throw Object.assign(new Error("locked"), { code: "EPERM" });
        },
      }),
    );
    expect(() => {
      blockedSink.write(`${"a".repeat(30)}\n`, true);
      blockedSink.write(`${"b".repeat(30)}\n`, true);
    }).not.toThrow();
    const blockedText = fs.readFileSync(path.join(blocked, "efharness-2026-06-01.jsonl"), "utf8");
    expect(blockedText).toContain("aaa");
    expect(blockedText).toContain("bbb");
    expect(warnings.some((warning) => warning.code === "EPERM" && warning.operation === "rotate")).toBe(
      true,
    );

    const recovered = trackDir("ebusy");
    let attempts = 0;
    const recoveredSink = track(
      new RotatingJsonlSink({
        directory: recovered,
        redactor: new SecretRedactor(),
        maxBytes: 40,
        clock: () => new Date("2026-06-01T00:00:00.000Z"),
        renameImpl: (from, to) => {
          attempts += 1;
          if (attempts < 3) throw Object.assign(new Error("busy"), { code: "EBUSY" });
          fs.renameSync(from, to);
        },
      }),
    );
    recoveredSink.write(`${"c".repeat(30)}\n`, true);
    recoveredSink.write(`${"d".repeat(30)}\n`, true);
    expect(attempts).toBe(3);
    const archived = fs
      .readdirSync(recovered)
      .filter((name) => /^efharness-2026-06-01\.\d+\.jsonl$/.test(name));
    expect(archived.length).toBe(1);
    const archivedName = archived[0];
    expect(archivedName).toBeDefined();
    expect(fs.readFileSync(path.join(recovered, archivedName ?? ""), "utf8")).toContain("ccc");
    expect(fs.readFileSync(path.join(recovered, "efharness-2026-06-01.jsonl"), "utf8")).toContain("ddd");
  });

  it("reports ENOSPC on stderr instead of throwing and keeps the line redacted", () => {
    const directory = trackDir("enospc");
    const secret = "DiskFullSecret99";
    const redactor = new SecretRedactor();
    redactor.register("DISK", secret);
    const warnings: DiskWarning[] = [];
    const stderr: string[] = [];
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor,
        onDiskWarning: (warning) => warnings.push(warning),
        stderr: {
          write(chunk) {
            stderr.push(String(chunk));
          },
        },
        writeImpl: () => {
          throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        },
      }),
    );
    expect(() => sink.write(`hello ${secret}\n`, true)).not.toThrow();
    expect(warnings.some((warning) => warning.code === "ENOSPC")).toBe(true);
    const reported = stderr.join("");
    expect(reported).toContain("[disk-warning]");
    expect(reported).not.toContain(secret);
    expect(reported).toContain("[REDACTED:DISK]");
  });

  it("buffers non-critical writes and flushes them on demand and on beforeExit", async () => {
    const directory = trackDir("buffer");
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor: new SecretRedactor(),
        clock: () => new Date("2026-04-01T00:00:00.000Z"),
      }),
    );
    sink.write("buffered-line\n");
    const file = sink.activeFile();
    expect(file).toBeUndefined();
    sink.flush();
    const active = sink.activeFile();
    expect(active).toBeDefined();
    expect(fs.readFileSync(active ?? "", "utf8")).toContain("buffered-line");

    const hookedDir = trackDir("shutdown");
    const hooked = track(
      new RotatingJsonlSink({
        directory: hookedDir,
        redactor: new SecretRedactor(),
        bindShutdown: true,
        clock: () => new Date("2026-04-02T00:00:00.000Z"),
      }),
    );
    hooked.write("on-exit\n");
    expect(hooked.activeFile()).toBeUndefined();
    process.emit("beforeExit", 0);
    const flushed = hooked.activeFile();
    expect(flushed).toBeDefined();
    expect(fs.readFileSync(flushed ?? "", "utf8")).toContain("on-exit");
    await new Promise((resolve) => setImmediate(resolve));
  });

  it("redacts at the sink boundary even when the caller passes a raw line", () => {
    const directory = trackDir("boundary");
    const secret = "BoundarySecret99";
    const redactor = new SecretRedactor();
    redactor.register("BOUNDARY", secret);
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor,
        clock: () => new Date("2026-04-03T00:00:00.000Z"),
      }),
    );
    sink.write(`leak ${secret}\n`, true);
    const text = fs.readFileSync(sink.activeFile() ?? "", "utf8");
    expect(text).not.toContain(secret);
    expect(text).toContain("[REDACTED:BOUNDARY]");
  });

  it("does not throw when retention unlink hits EPERM", () => {
    const directory = trackDir("unlink");
    fs.writeFileSync(path.join(directory, "efharness-2010-01-01.jsonl"), "old\n");
    const warnings: DiskWarning[] = [];
    const sink = track(
      new RotatingJsonlSink({
        directory,
        redactor: new SecretRedactor(),
        clock: () => new Date("2026-01-01T00:00:00.000Z"),
        onDiskWarning: (warning) => warnings.push(warning),
        unlinkImpl: () => {
          throw Object.assign(new Error("busy"), { code: "EPERM" });
        },
      }),
    );
    expect(() => sink.prune()).not.toThrow();
    expect(warnings.some((warning) => warning.code === "EPERM" && warning.operation === "prune")).toBe(
      true,
    );
    expect(fs.existsSync(path.join(directory, "efharness-2010-01-01.jsonl"))).toBe(true);
  });
});

function trackDir(name: string): string {
  const directory = tempDir(name);
  directories.push(directory);
  return directory;
}

function track(sink: RotatingJsonlSink): RotatingJsonlSink {
  sinks.push(sink);
  return sink;
}
});

describe("scan-for-secrets", () => {
describe("scanForSecrets", () => {
  it("returns exact character ranges for pasted api keys and pem headers", () => {
    const key = `${prefixes.stripeLive}${repeatAlphabet(20)}`;
    const header = pemHeader();
    const text = `please use ${key} then ${header} thanks`;
    const findings = scanForSecrets(text);
    const keyHit = findings.find((hit) => hit.label === SECRET_LABEL.stripeLive);
    const pemHit = findings.find((hit) => hit.label === SECRET_LABEL.pem);
    expect(keyHit).toBeDefined();
    expect(pemHit).toBeDefined();
    expect(text.slice(keyHit?.start, keyHit?.end)).toBe(key);
    expect(text.slice(pemHit?.start, pemHit?.end)).toBe(header);
    expect(findings.map((hit) => hit.start)).toEqual([...findings.map((hit) => hit.start)].sort((a, b) => a - b));
  });

  it("covers a full private key block, not only the header", () => {
    const block = pemBlock("QUJDREVGR0hJSktMTU5PUA==", "RSA");
    const text = `start\n${block}end`;
    const hit = scanForSecrets(text).find((finding) => finding.label === SECRET_LABEL.pem);
    expect(hit).toBeDefined();
    expect(text.slice(hit?.start, hit?.end)).toContain(pemHeader("RSA"));
    expect(text.slice(hit?.start, hit?.end)).toContain("QUJDREVGR0hJSktMTU5PUA==");
    expect(text.slice(hit?.start, hit?.end)).toContain(pemFooterSafe());
  });

  it("locates github, aws, google, bearer, and basic-auth secrets", () => {
    const github = `${prefixes.github}${repeatAlphabet(36)}`;
    const aws = `${prefixes.aws}${upperAlphabet(16)}`;
    const google = `${prefixes.google}${repeatAlphabet(35, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")}`;
    const jwt = fakeJwt();
    const text = `gh ${github} aws ${aws} g ${google} Bearer ${jwt} https://admin:Sup3rS3cret!!@db.internal/app`;
    const findings = scanForSecrets(text);
    expect(slice(text, findings, SECRET_LABEL.github)).toBe(github);
    expect(slice(text, findings, SECRET_LABEL.aws)).toBe(aws);
    expect(slice(text, findings, SECRET_LABEL.google)).toBe(google);
    expect(slice(text, findings, SECRET_LABEL.bearerJwt)).toBe(`Bearer ${jwt}`);
    expect(slice(text, findings, SECRET_LABEL.urlBasicAuth)).toBe("admin:Sup3rS3cret!!");
  });

  it("locates a vault value and a high-entropy assignment with value-only offsets", () => {
    const redactor = new SecretRedactor();
    const secret = "VaultOnlyValue99";
    redactor.register("vault.token", secret);
    const text = `note ${secret} and api_key="${entropySample}" done`;
    const findings = scanForSecrets(text, redactor);
    expect(slice(text, findings, "VAULT_TOKEN")).toBe(secret);
    expect(slice(text, findings, SECRET_LABEL.highEntropy)).toBe(entropySample);
  });

  it("does not flag ordinary code snippets", () => {
    const code = [
      "export function add(left: number, right: number) {",
      '  const name = "development";',
      "  const enabled = true;",
      "  const port = 3000;",
      "  return left + right;",
      "}",
      'const token = "short";',
      'const api_key = "replace_me";',
      'const password = "hunter2";',
      "class AuthorizationError extends Error {}",
      'function bearerTokenName() { return "none"; }',
      'const url = "https://example.com/docs";',
      'const id = "123e4567-e89b-12d3-a456-426614174000";',
      "const hash = \"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\";",
    ].join("\n");
    expect(scanForSecrets(code)).toEqual([]);
  });
});

function slice(
  text: string,
  findings: readonly { start: number; end: number; label: string }[],
  label: string,
): string {
  const hit = findings.find((finding) => finding.label === label);
  expect(hit).toBeDefined();
  return text.slice(hit?.start, hit?.end);
}

function pemFooterSafe(): string {
  return pemHeader("RSA").replace(pieceBegin(), pieceEnd());
}

function pieceBegin(): string {
  return ["BEGIN"].join("");
}

function pieceEnd(): string {
  return ["END"].join("");
}
});

describe("secret-redactor", () => {
const vaultSecret = "S3cret/Value+Plus==";

function redactorWithVault(): SecretRedactor {
  const redactor = new SecretRedactor();
  redactor.register("STRIPE_SECRET_KEY", vaultSecret);
  return redactor;
}

describe("SecretRedactor", () => {
  it("masks raw, base64, base64url, url-encoded, and json-escaped vault values", () => {
    const redactor = redactorWithVault();
    const forms = secretForms(vaultSecret);
    const redacted = redactor.redact(forms.join(" | "));
    for (const form of forms) expect(redacted).not.toContain(form);
    expect(redacted).toContain("[REDACTED:STRIPE_SECRET_KEY]");
    expect(redacted).toBe(redactor.redact(redacted));
  });

  it("catches a base64 secret nested inside a url-encoded HAR query string", () => {
    const redactor = redactorWithVault();
    const base64 = Buffer.from(vaultSecret).toString("base64");
    expect(base64).toMatch(/[+/=]/);
    const query = `https://example.test/search?q=${encodeURIComponent(base64)}&raw=${encodeURIComponent(vaultSecret)}`;
    const redacted = redactor.redact(query);
    expect(redacted).not.toContain(vaultSecret);
    expect(redacted).not.toContain(base64);
    expect(redacted).not.toContain(encodeURIComponent(vaultSecret));
    expect(redacted).not.toContain(encodeURIComponent(base64));
    expect(redacted).toContain("example.test");
  });

  it("redacts a json-escaped vault secret that contains quotes and backslashes", () => {
    const redactor = new SecretRedactor();
    const secret = 'ab"cd\\efgh';
    expect(secret.length).toBeGreaterThanOrEqual(8);
    redactor.register("QUOTED", secret);
    const encoded = JSON.stringify({ secret });
    const escaped = JSON.stringify(secret).slice(1, -1);
    expect(escaped).not.toBe(secret);
    const redacted = redactor.redact(encoded);
    expect(redacted).not.toContain(escaped);
    expect(redacted).toContain("[REDACTED:QUOTED]");
  });

  it("ignores registered values shorter than 8 characters", () => {
    const redactor = new SecretRedactor();
    redactor.register("FLAG", "true");
    redactor.register("ENV", "dev");
    const text = "true dev development mode";
    expect(redactor.redact(text)).toBe(text);
  });

  it("matches an 8 character vault value and replaces every copy", () => {
    const redactor = new SecretRedactor();
    const secret = "abcd1234";
    redactor.register("EIGHT", secret);
    expect(redactor.redact(`xx${secret}yy ${secret}`)).toBe(
      "xx[REDACTED:EIGHT]yy [REDACTED:EIGHT]",
    );
    expect(redactor.forget("EIGHT")).toBe(true);
    expect(redactor.redact(secret)).toBe(secret);
  });

  it("redacts builtin provider tokens and private key blocks", () => {
    const redactor = new SecretRedactor();
    const stripe = `${prefixes.stripeLive}${repeatAlphabet(24)}`;
    const stripeTest = `${prefixes.stripeTest}${repeatAlphabet(18)}`;
    const anthropic = `${prefixes.anthropic}${repeatAlphabet(24)}`;
    const project = `${prefixes.openaiProject}${repeatAlphabet(24)}`;
    const router = `${prefixes.openRouter}${repeatAlphabet(24)}`;
    const google = `${prefixes.google}${repeatAlphabet(35, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")}`;
    const github = `${prefixes.github}${repeatAlphabet(36)}`;
    const oauth = `${prefixes.githubOauth}${repeatAlphabet(36)}`;
    const fine = `${prefixes.githubFine}${repeatAlphabet(30, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_")}`;
    const aws = `${prefixes.aws}${upperAlphabet(16)}`;
    const body = "MIIEowIBAAKCAQEA1234567890abcd";
    const pem = pemBlock(body);
    const text = [stripe, stripeTest, anthropic, project, router, google, github, oauth, fine, aws, pem].join(
      "\n",
    );
    const redacted = redactor.redact(text);
    for (const secret of [stripe, stripeTest, anthropic, project, router, google, github, oauth, fine, aws, body]) {
      expect(redacted).not.toContain(secret);
    }
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.stripeLive}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.stripeTest}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.githubOauth}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.githubFine}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.anthropic}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.openaiProject}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.openRouter}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.google}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.github}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.aws}]`);
    expect(redacted).toContain(`[REDACTED:${SECRET_LABEL.pem}]`);
  });

  it("redacts bearer jwts and url basic-auth credentials without dropping the host", () => {
    const redactor = new SecretRedactor();
    const jwt = fakeJwt();
    const text = `call Bearer ${jwt} via https://admin:Sup3rS3cret!!@db.internal:5432/app`;
    const redacted = redactor.redact(text);
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain("Sup3rS3cret!!");
    expect(redacted).toContain("[REDACTED:BEARER_JWT]");
    expect(redacted).toContain("https://[REDACTED:URL_BASIC_AUTH]@db.internal:5432/app");
  });

  it("redacts high-entropy assignments and leaves ordinary code alone", () => {
    const redactor = new SecretRedactor();
    const assigned = `api_key="${entropySample}"`;
    expect(redactor.redact(assigned)).toBe('api_key="[REDACTED:HIGH_ENTROPY]"');
    const ordinary = [
      "export function add(left: number, right: number) {",
      '  const name = "development";',
      "  const enabled = true;",
      "  return left + right;",
      "}",
      'const token = "short";',
      'const password = "hunter2";',
    ].join("\n");
    expect(redactor.redact(ordinary)).toBe(ordinary);
  });

  it("redacts sensitive headers, nested errors, and circular values", () => {
    const redactor = redactorWithVault();
    const cause = new Error(`cause ${vaultSecret}`);
    const error = new Error(`failed ${vaultSecret}`);
    error.stack = `Error: failed ${vaultSecret}\n    at run (file.js:1:1)`;
    error.cause = cause;
    cause.cause = error;
    const value = {
      request: {
        headers: {
          Authorization: `Bearer ${vaultSecret}`,
          Cookie: `session=${vaultSecret}`,
          "Set-Cookie": `a=${vaultSecret}`,
          "X-Api-Key": vaultSecret,
          Accept: "application/json",
        },
      },
      listed: {
        headers: [
          ["Authorization", vaultSecret],
          ["Accept", "application/json"],
        ],
      },
      error,
      big: 42n,
      buf: Buffer.from(vaultSecret),
      self: {} as { self?: unknown },
    };
    value.self.self = value.self;
    const redacted = redactor.redactValue(value) as {
      request: { headers: Record<string, string> };
      listed: { headers: unknown[] };
      error: { message: string; stack: string; cause: { message: string; cause: string } };
      big: string;
      buf: { type: string; byteLength: number };
      self: { self: string };
    };
    expect(redacted.request.headers.Authorization).toBe("[REDACTED:AUTHORIZATION]");
    expect(redacted.request.headers.Cookie).toBe("[REDACTED:COOKIE]");
    expect(redacted.request.headers["Set-Cookie"]).toBe("[REDACTED:SET_COOKIE]");
    expect(redacted.request.headers["X-Api-Key"]).toBe("[REDACTED:X_API_KEY]");
    expect(redacted.request.headers.Accept).toBe("application/json");
    expect(redacted.listed.headers[0]).toEqual(["Authorization", "[REDACTED:AUTHORIZATION]"]);
    expect(redacted.listed.headers[1]).toEqual(["Accept", "application/json"]);
    expect(JSON.stringify(redacted)).not.toContain(vaultSecret);
    expect(redacted.error.message).toContain("[REDACTED:STRIPE_SECRET_KEY]");
    expect(redacted.error.stack).not.toContain(vaultSecret);
    expect(redacted.error.stack).toContain("at run");
    expect(redacted.error.cause.message).toContain("[REDACTED:STRIPE_SECRET_KEY]");
    expect(redacted.error.cause.cause).toBe("[Circular]");
    expect(redacted.big).toBe("42");
    expect(redacted.buf).toEqual({ type: "Buffer", byteLength: Buffer.byteLength(vaultSecret) });
    expect(redacted.self.self).toBe("[Circular]");
  });

  it("redacts a header map through redactHeaders", () => {
    const redacted = redactorWithVault().redactHeaders({
      authorization: vaultSecret,
      accept: "application/json",
    });
    expect(redacted.authorization).toBe("[REDACTED:AUTHORIZATION]");
    expect(redacted.accept).toBe("application/json");
  });

  it("catches a 40 character secret split across two chunks, including buffer chunks", () => {
    const redactor = new SecretRedactor();
    const secret = `canary${repeatAlphabet(34)}`;
    expect(secret).toHaveLength(40);
    redactor.register("CANARY", secret);
    const text = readStream(redactor, [secret.slice(0, 20), secret.slice(20)]);
    expect(text).not.toContain(secret);
    expect(text).toContain("[REDACTED:CANARY]");

    const buffered = readStream(redactor, [
      Buffer.from(secret.slice(0, 20)),
      Buffer.from(secret.slice(20)),
    ]);
    expect(buffered).not.toContain(secret);
    expect(buffered).toContain("[REDACTED:CANARY]");
  });

  it("forgets an existing label when re-registered with a short value", () => {
    const redactor = new SecretRedactor();
    const longValue = "longRegisteredSecret123";
    redactor.register("ROTATED", longValue);
    expect(redactor.redact(`val=${longValue}`)).toBe("val=[REDACTED:ROTATED]");
    redactor.register("ROTATED", "short");
    expect(redactor.redact(`val=${longValue} short`)).toBe(`val=${longValue} short`);
    expect(redactor.forget("ROTATED")).toBe(false);
  });

  it("does not leak the tail of a variable-length builtin key split across chunks", () => {
    const redactor = new SecretRedactor();
    const stripe = `${prefixes.stripeLive}${repeatAlphabet(32)}`;
    const chunk1 = `${"a".repeat(100)} ${stripe.slice(0, 24)}`;
    const chunk2 = `${stripe.slice(24)} tail`;
    const stream = redactor.openStream({ overlap: 16 });
    const output = stream.push(chunk1) + stream.push(chunk2) + stream.flush();
    expect(output).not.toContain(stripe);
    expect(output).not.toContain(stripe.slice(24));
    expect(output).toContain(`[REDACTED:${SECRET_LABEL.stripeLive}]`);
    expect(output).toContain(" tail");
  });

  it("redacts stripe live tokens split at every byte offset with zero leaked tail bytes", () => {
    const redactor = new SecretRedactor();
    const token = `${prefixes.stripeLive}1234567890abcdef`;
    const payload = `head ${token} tail`;
    const bytes = Buffer.from(payload, "utf8");
    for (let split = 1; split < bytes.length; split += 1) {
      const stream = redactor.openStream({ overlap: 16 });
      const output =
        stream.push(bytes.subarray(0, split)) +
        stream.push(bytes.subarray(split)) +
        stream.flush();
      expect(output).toBe(`head [REDACTED:${SECRET_LABEL.stripeLive}] tail`);
    }
  });

  it("decodes multi-byte UTF-8 split across Uint8Array chunks without corruption", () => {
    const redactor = new SecretRedactor();
    const secret = "caféSecretValue123";
    redactor.register("UTF8_KEY", secret);
    const bytes = Buffer.from(`prefix ${secret} suffix`, "utf8");
    const splitAt = bytes.indexOf(0xc3) + 1;
    const stream = redactor.openStream({ overlap: 8 });
    const output =
      stream.push(bytes.subarray(0, splitAt)) +
      stream.push(bytes.subarray(splitAt)) +
      stream.flush();
    expect(output).toBe("prefix [REDACTED:UTF8_KEY] suffix");
  });

  it("keeps a secret fragment that straddles a large chunk inside the overlap window", () => {
    const redactor = new SecretRedactor();
    const secret = `canary${repeatAlphabet(34)}`;
    redactor.register("CANARY", secret);
    const stream = redactor.openStream({ overlap: 64 });
    const output = [
      stream.push(`${"p".repeat(200)}${secret.slice(0, 20)}`),
      stream.push(`${secret.slice(20)} tail`),
      stream.flush(),
    ].join("");
    expect(output).not.toContain(secret);
    expect(output.startsWith("p")).toBe(true);
    expect(output).toContain(" tail");
    expect(output).toContain("[REDACTED:CANARY]");
  });

  it("uses only the [REDACTED:LABEL] placeholder shape", () => {
    const redactor = redactorWithVault();
    const stripe = `${prefixes.stripeTest}${repeatAlphabet(18)}`;
    const redacted = redactor.redact(`${vaultSecret} ${stripe} ${pemHeader()}`);
    const labels = redacted.match(/\[REDACTED:[^\]]+\]/g) ?? [];
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(label).toMatch(/^\[REDACTED:[A-Z0-9_]+\]$/);
  });
});

function readStream(redactor: SecretRedactor, chunks: readonly (string | Buffer)[]): string {
  const stream = redactor.openStream();
  return chunks.map((chunk) => stream.push(chunk)).join("") + stream.flush();
}
});

describe("structured-logger", () => {
const fixed = new Date("2026-03-04T05:06:07.008Z");

describe("StructuredLogger", () => {
  it("writes mandatory utc fields and redacts before the sink sees the line", () => {
    const secret = "LoggerSecretValue";
    const redactor = new SecretRedactor();
    redactor.register("STRIPE_SECRET_KEY", secret);
    const sink = memorySink();
    const logger = new StructuredLogger({
      component: "harnessd",
      sink,
      redactor,
      now: () => fixed,
      projectId: "project-1",
      taskId: "T1",
      attemptId: "A1",
    });
    logger.info(`hello ${secret}`, { nested: { token: secret } });
    logger.flush();
    expect(sink.lines).toHaveLength(1);
    const line = sink.lines[0] ?? "";
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(line).not.toContain(secret);
    const record = JSON.parse(line) as Record<string, unknown>;
    expect(record.ts).toBe("2026-03-04T05:06:07.008Z");
    expect(record.epochMs).toBe(fixed.getTime());
    expect(record.level).toBe("info");
    expect(record.component).toBe("harnessd");
    expect(record.traceId).toBe(UNSET_TRACE_ID);
    expect(record.spanId).toBe(UNSET_SPAN_ID);
    expect(record.projectId).toBe("project-1");
    expect(record.taskId).toBe("T1");
    expect(record.attemptId).toBe("A1");
    expect(record.msg).toContain("[REDACTED:STRIPE_SECRET_KEY]");
    expect(JSON.stringify(record.fields)).toContain("[REDACTED:STRIPE_SECRET_KEY]");
  });

  it("skips disabled debug formatting before reading fields", () => {
    let reads = 0;
    const sink = memorySink();
    const logger = new StructuredLogger({
      component: "harnessd",
      sink,
      redactor: new SecretRedactor(),
      level: "info",
    });
    logger.debug("hidden-debug", {
      get leak() {
        reads += 1;
        return "nope";
      },
    });
    logger.info("visible-info");
    expect(reads).toBe(0);
    expect(sink.lines.join("")).not.toContain("hidden-debug");
    expect(sink.lines.join("")).toContain("visible-info");
  });

  it("flushes error and fatal lines immediately and keeps info buffered", () => {
    const secret = "ImmediateSecret9";
    const redactor = new SecretRedactor();
    redactor.register("NOW", secret);
    const sink = memorySink();
    let writes = 0;
    const wrapped: LogSink = {
      write(line, immediate) {
        writes += 1;
        expect(immediate).toBe(true);
        expect(line).not.toContain(secret);
        sink.write(line, immediate);
      },
      flush() {
        sink.flush();
      },
      close() {
        sink.close();
      },
    };
    const logger = new StructuredLogger({ component: "harnessd", sink: wrapped, redactor });
    logger.error("boom-now", { token: secret });
    expect(writes).toBe(1);
    expect(sink.lines.join("")).toContain("boom-now");
  });

  it("serializes cycles, bigint, buffers, and error stacks without throwing", () => {
    const secret = "StackSecretValue1";
    const redactor = new SecretRedactor();
    redactor.register("STACK", secret);
    const sink = memorySink();
    const logger = new StructuredLogger({ component: "harnessd", sink, redactor, now: () => fixed });
    const cycle: { name: string; self?: unknown } = { name: "left" };
    cycle.self = cycle;
    const error = new Error(`failed ${secret}`);
    error.stack = `Error: failed ${secret}\n    at run (file.js:1:1)`;
    const fields: { boom?: string } = {};
    Object.defineProperty(fields, "boom", {
      enumerable: true,
      get() {
        throw new Error(`explode ${secret}`);
      },
    });
    expect(() => logger.info("cycle", { cycle, big: 42n, buf: Buffer.from(secret), error })).not.toThrow();
    expect(() => logger.info("throws", fields)).not.toThrow();
    logger.flush();
    const text = sink.lines.join("");
    expect(text).not.toContain(secret);
    const parsed = JSON.parse(sink.lines[0] ?? "{}") as {
      fields: { big: string; buf: { type: string; byteLength: number }; cycle: { self: string } };
    };
    expect(parsed.fields.big).toBe("42");
    expect(parsed.fields.buf).toEqual({ type: "Buffer", byteLength: Buffer.byteLength(secret) });
    expect(parsed.fields.cycle.self).toBe("[Circular]");
    expect(text).toContain("[REDACTED:LOG_FAILURE]");
  });

  it("copies the active span ids onto the log record", () => {
    const redactor = new SecretRedactor();
    const traceSink = memorySink();
    const logSink = memorySink();
    const tracer = new LocalTracer({ redactor, sink: traceSink });
    const logger = new StructuredLogger({
      component: "harnessd",
      sink: logSink,
      redactor,
      tracer,
      now: () => fixed,
    });
    const span = tracer.startTransaction("coord");
    span.run(() => {
      logger.info("inside");
    });
    span.end("ok");
    const record = JSON.parse(logSink.lines[0] ?? "{}") as { traceId: string; spanId: string };
    expect(record.traceId).toBe(span.span.traceId);
    expect(record.spanId).toBe(span.span.spanId);
    expect(record.traceId).not.toBe(UNSET_TRACE_ID);
  });

  it("does not throw when the sink fails", () => {
    const sink: LogSink = {
      write() {
        throw new Error("disk");
      },
      flush() {},
      close() {},
    };
    const logger = new StructuredLogger({
      component: "harnessd",
      sink,
      redactor: new SecretRedactor(),
    });
    expect(() => logger.info("still-alive")).not.toThrow();
  });
});
});

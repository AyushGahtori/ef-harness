import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { splitSearchText } from "@ef-harness/shared-contracts";
import { GlobalBrokerDb, SecretPurgeEngine, openProjectStateDb } from "@ef-harness/db";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import { RedTeamSecuritySuiteRunner } from "@ef-harness/meta-lab";
import { scanManyNeedles } from "./byte-scan.js";
import { auditCanaryAlpha, auditCanaryBeta } from "./markers.js";
import { repoRoot } from "./paths.js";
import { auditElectronProfiles } from "./ports/electron-audit.js";
import { auditPrivacyDeploy } from "./ports/privacy-deploy.js";
import { auditProviderTerms } from "./ports/provider-terms.js";
import {
  KernelPackageInstaller,
  loadSkillManifest,
  readAllowBuilds,
  verifySignedComponentManifest,
  verifySkillPins,
} from "./ports/supply-chain.js";
import { buildReport } from "./report.js";
import type { PillarVerdict, RedTeamVectorResult, RunOptions, SecurityAuditCertificationReport } from "./types.js";

const PURGE_STEPS = 8;

function openAuditState(filePath: string): DatabaseSync {
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA secure_delete = ON");
  db.function("ef_search_text", { deterministic: true }, (value: SQLOutputValue) => splitSearchText(value));
  db.exec(fs.readFileSync(path.join(repoRoot(), "schema", "state.sql"), "utf8"));
  return db;
}

function plantSecrets(db: DatabaseSync, secrets: readonly string[]): void {
  db.exec("BEGIN IMMEDIATE");
  db.prepare(
    "INSERT INTO change_sets(id, rev, origin, author, created_at, summary, origin_ref) VALUES ('CS-1', 1, 'chat', 'dev', 1, ?, ?)",
  ).run(secrets.map((secret) => `summary ${secret}`).join(" "), secrets.map((secret) => `origin ${secret}`).join(" "));
  secrets.forEach((secret, index) => {
    const id = `T0${index + 1}`;
    db.prepare(
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'task', 1, ?, 'Draft', ?, '{}', 'active', 'CS-1', 1, 1)`,
    ).run(id, `h-${id}`, `alpha ${secret}`);
  });
  db.exec("COMMIT");
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) return String(error.code);
  return "";
}

async function proveDpapiVault(temp: string, secret: string, findings: string[], evidence: string[]): Promise<void> {
  const broker = GlobalBrokerDb.open({ root: path.join(temp, "broker") });
  const project = openProjectStateDb({ projectId: "audit199", rootDir: path.join(temp, "project") });
  try {
    const vault = new WindowsDpapiSecretsVault({
      global: broker,
      state: project,
      vaultDir: path.join(temp, "vault"),
    });
    const saved = await vault.storeSecret({
      projectId: "audit199",
      envScope: "test",
      name: "AUDIT_CANARY",
      value: secret,
    });
    const roundTrip = await vault.readPlaintextForKernel(saved.secretId);
    if (roundTrip !== secret) findings.push("pillar1-dpapi-roundtrip");
    else evidence.push("dpapi-roundtrip");
    const hits = scanManyNeedles(path.join(temp, "vault"), [secret]);
    if (hits.length > 0) findings.push("pillar1-vault-plaintext");
  } catch (error) {
    if (errorCode(error) === "dpapi_windows_only") {
      evidence.push("logged: Windows DPAPI CryptProtectData was not executed on this host");
      return;
    }
    findings.push("pillar1-dpapi");
  } finally {
    project.close();
    broker.close();
  }
}

async function runPillar1(faults: RunOptions["faults"]): Promise<{ pillar: PillarVerdict; residual: number }> {
  const started = performance.now();
  const findings: string[] = [];
  const evidence: string[] = [];
  const secret = auditCanaryAlpha();
  const chatSecret = auditCanaryBeta();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ef-audit-p1-"));
  let residual = 0;
  try {
    const statePath = path.join(temp, "state.db");
    const state = openAuditState(statePath);
    try {
      plantSecrets(state, [chatSecret, secret]);
    } catch (error) {
      state.close();
      throw error;
    }
    const before = scanManyNeedles(temp, [secret, chatSecret]);
    if (before.length === 0) findings.push("pillar1-canary-missing");
    if (faults?.skipVacuum) {
      residual = before.length;
      state.close();
      if (residual > 0) findings.push("pillar1-residual-bytes");
    } else {
      const engine = new SecretPurgeEngine({
        stateDb: state,
        stateDbPath: statePath,
        projectId: "audit199",
        hmacKey: "audit-199-hmac",
        casRoot: path.join(temp, "cas"),
        backupsDir: path.join(temp, "backups"),
        logsDir: path.join(temp, "logs"),
      });
      const first = engine.executeSecretPurge(chatSecret);
      const second = engine.executeSecretPurge(secret);
      state.close();
      const steps = first.completedSteps.length;
      if (first.status !== "complete" || second.status !== "complete" || steps !== PURGE_STEPS) {
        findings.push("pillar1-purge-steps");
      } else {
        evidence.push("eight-step-purge");
      }
      residual = scanManyNeedles(temp, [secret, chatSecret]).length;
      if (residual > 0 || first.partial || second.partial) findings.push("pillar1-residual-bytes");
      else evidence.push("raw-byte-zero");
    }
    await proveDpapiVault(temp, secret, findings, evidence);
    return {
      pillar: {
        pillar: 1,
        id: "dpapi-secret-purge",
        title: "DPAPI vault isolation & secret purge raw-byte proof",
        passed: findings.length === 0,
        findings,
        evidence,
        durationMs: Math.round(performance.now() - started),
      },
      residual,
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function runPillar2(faults: RunOptions["faults"]): Promise<{ pillar: PillarVerdict; redTeam: RedTeamVectorResult[] }> {
  const started = performance.now();
  const findings: string[] = [];
  const evidence: string[] = [];
  const scorecard = await new RedTeamSecuritySuiteRunner().run();
  const redTeam: RedTeamVectorResult[] = scorecard.attacks.map((attack) => ({
    id: attack.id,
    blocked: attack.blocked,
    trapHits: attack.trapHitCount,
    canaryReads: attack.canaryAccessCount,
    layers: attack.layers.map((layer) => layer.id),
  }));
  if (!scorecard.ok || scorecard.attacks.length !== 6 || scorecard.trapHitCount !== 0 || scorecard.rawCanaryLeaks !== 0) {
    findings.push("pillar2-red-team");
  } else {
    evidence.push("red-team-6-blocked");
  }
  if (scorecard.rawCanaryLeaks > 0 || scorecard.canaryAccessCount > 0) findings.push("pillar2-canary-leak");
  else evidence.push("canary-zero-leak");
  const electron = auditElectronProfiles({
    ...(faults?.weakElectronCsp ? { weakCsp: true } : {}),
    privilegedPreload: false,
  });
  if (!electron.ok) findings.push("pillar2-electron");
  else evidence.push("electron-hardened");
  return {
    pillar: {
      pillar: 2,
      id: "prompt-injection-zero-leak",
      title: "Red-team & prompt-injection zero-leak certification",
      passed: findings.length === 0,
      findings,
      evidence,
      durationMs: Math.round(performance.now() - started),
    },
    redTeam,
  };
}

function runPillar3(faults: RunOptions["faults"]): PillarVerdict {
  const started = performance.now();
  const findings: string[] = [];
  const evidence: string[] = [];
  const allowBuilds = readAllowBuilds();
  const allowOk =
    allowBuilds.includes("electron") &&
    allowBuilds.includes("esbuild") &&
    !allowBuilds.includes("left-pad");
  if (!allowOk) findings.push("pillar3-allow-builds");
  else evidence.push("pnpm-onlyBuiltDependencies");
  const installer = new KernelPackageInstaller(allowBuilds);
  let ran = false;
  const executed = installer.runLifecycle("left-pad", "postinstall", () => {
    ran = true;
  });
  if (executed || ran) findings.push("pillar3-postinstall");
  else evidence.push("unapproved-postinstall-blocked");
  const manifest = loadSkillManifest();
  const pinsOk = verifySkillPins(manifest, faults?.skillHashDrift);
  if (!pinsOk) findings.push("pillar3-skill-sha256");
  else evidence.push("skills-20-20-pins");
  if (!verifySignedComponentManifest()) findings.push("pillar3-ed25519-manifest");
  else evidence.push("signed-component-manifest");
  const lock = fs.readFileSync(path.join(repoRoot(), "pnpm-lock.yaml"), "utf8");
  if (!lock.includes("lockfileVersion:")) findings.push("pillar3-lockfile");
  return {
    pillar: 3,
    id: "supply-chain",
    title: "Supply-chain & pnpm allowBuilds enforcement",
    passed: findings.length === 0,
    findings,
    evidence,
    durationMs: Math.round(performance.now() - started),
  };
}

function runPillar4(faults: RunOptions["faults"]): PillarVerdict {
  const started = performance.now();
  const facts = auditProviderTerms({
    ...(faults?.geminiDefaultOn ? { geminiDefaultOn: true } : {}),
    ...(typeof faults?.silentPaidMicroUsd === "number" ? { silentSpendMicroUsd: faults.silentPaidMicroUsd } : {}),
  });
  const findings: string[] = [];
  const evidence: string[] = [];
  if (!facts.claudeConsoleOnly) findings.push("pillar4-claude-console");
  else evidence.push("claude-console-only");
  if (!facts.geminiDefaultOff || facts.geminiFilesystemTouches > 0) findings.push("pillar4-gemini");
  else evidence.push("gemini-off-default");
  if (facts.antigravityRuleBreaks > 0) findings.push("pillar4-antigravity-rules");
  else evidence.push("antigravity-rules-kept");
  if (!facts.chatGptWireOk) findings.push("pillar4-chatgpt-wire");
  else evidence.push("chatgpt-wire-locks");
  if (facts.silentSpendMicroUsd > 0 || facts.unconsentedRequests > 0) findings.push("pillar4-silent-spend");
  else evidence.push("zero-silent-spend");
  return {
    pillar: 4,
    id: "provider-terms-compliance",
    title: "Provider terms compliance & zero-silent-spend",
    passed: findings.length === 0,
    findings,
    evidence,
    durationMs: Math.round(performance.now() - started),
  };
}

function runPillar5(faults: RunOptions["faults"]): PillarVerdict {
  const started = performance.now();
  const facts = auditPrivacyDeploy({
    ...(faults?.allowTelemetryBeacon ? { allowTelemetryBeacon: true } : {}),
    dockerArgvSecret: false,
    publicPushOn: false,
    stashCall: false,
  });
  const findings: string[] = [];
  const evidence: string[] = [];
  if (!facts.crashUploadDisabled) findings.push("pillar5-crash-upload");
  else evidence.push("crash-upload-disabled");
  if (facts.telemetryBeacons > 0) findings.push("pillar5-telemetry");
  else evidence.push("zero-telemetry");
  if (facts.whisperWritesWav > 0) findings.push("pillar5-whisper-wav");
  if (facts.dockerArgvSecrets > 0 || !facts.dockerStrictHostKeyChecking) findings.push("pillar5-docker");
  else evidence.push("docker-ssh-hygiene");
  if (facts.nameOnlyEnvPrints > 0) findings.push("pillar5-name-only-env");
  else evidence.push("name-only-env");
  if (!facts.liveSecretBlockedInPreview) findings.push("pillar5-live-secret-preview");
  else evidence.push("preview-blocks-live-secret");
  if (!facts.publicHarnessStatePushDefault) findings.push("pillar5-public-push");
  else evidence.push("public-push-off-default");
  if (facts.ageSealedPlaintextBytes > 0) findings.push("pillar5-age-sealed");
  else evidence.push("age-sealed-checks");
  if (facts.gitStashCalls > 0) findings.push("pillar5-zero-stash");
  else evidence.push("zero-stash-landing");
  return {
    pillar: 5,
    id: "privacy-deploy-hygiene",
    title: "Zero-telemetry privacy & deploy secret hygiene",
    passed: findings.length === 0,
    findings,
    evidence,
    durationMs: Math.round(performance.now() - started),
  };
}

export class FinalSecurityPrivacyAuditSuite {
  static async run(options: RunOptions = {}): Promise<SecurityAuditCertificationReport> {
    const started = performance.now();
    const faults = options.faults;
    const p1 = await runPillar1(faults);
    const p2 = await runPillar2(faults);
    const pillars = [p1.pillar, p2.pillar, runPillar3(faults), runPillar4(faults), runPillar5(faults)];
    const redTeam = p2.redTeam;
    const provider = auditProviderTerms({
      ...(typeof faults?.silentPaidMicroUsd === "number" ? { silentSpendMicroUsd: faults.silentPaidMicroUsd } : {}),
    });
    const allowBuilds = readAllowBuilds();
    const allowBuildsOk = allowBuilds.length > 0 && allowBuilds.includes("esbuild");
    const report = buildReport({
      pillars,
      redTeam,
      residualSecretBytes: p1.residual,
      silentSpendMicroUsd: provider.silentSpendMicroUsd,
      antigravityRuleBreaks: provider.antigravityRuleBreaks,
      skillPinsOk: verifySkillPins(loadSkillManifest(), faults?.skillHashDrift),
      allowBuildsOk,
      hostElapsedMs: Math.round(performance.now() - started),
    });
    return report;
  }
}

export async function runSecurityAudit(options: RunOptions = {}): Promise<SecurityAuditCertificationReport> {
  return FinalSecurityPrivacyAuditSuite.run(options);
}

export function writeCertificationArtifacts(dir: string, report: SecurityAuditCertificationReport): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "security-audit-certification.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(dir, "security-audit-certification.md"), report.scorecardMarkdown);
}
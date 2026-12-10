#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyFusionManifestCoverage } from "./lib/integrity-manifest.mjs";
import { ensureDir } from "./lib/paths.mjs";

function hashFile(filePath, algorithm, encoding) {
  const hash = crypto.createHash(algorithm);
  hash.update(fs.readFileSync(filePath));
  return hash.digest(encoding);
}

/**
 * Generates electron-updater `latest.yml` and JSON update feed metadata (`latest.json`)
 * with SHA-512 digests and optional Fusion `integrity-manifest.json` coverage verification.
 *
 * @param {{
 *   version: string,
 *   artifacts: Array<string | { path: string, url?: string, arch?: string }>,
 *   outputDir?: string,
 *   releaseDate?: string,
 *   channel?: string,
 *   resourcesDir?: string,
 * }} options
 */
export function generateUpdateFeed(options) {
  if (!options.version || typeof options.version !== "string") {
    throw new Error("Update feed requires a non-empty version string");
  }
  if (!Array.isArray(options.artifacts) || options.artifacts.length === 0) {
    throw new Error("Update feed requires at least one installer artifact");
  }

  const releaseDate = options.releaseDate ?? new Date().toISOString();
  const channel = options.channel ?? "latest";

  const files = options.artifacts.map((entry) => {
    const artifactPath = typeof entry === "string" ? entry : entry.path;
    if (!fs.existsSync(artifactPath) || !fs.statSync(artifactPath).isFile()) {
      throw new Error(`Missing installer artifact: ${artifactPath}`);
    }
    const stat = fs.statSync(artifactPath);
    if (stat.size === 0) {
      throw new Error(`Empty installer artifact: ${artifactPath}`);
    }
    const url = (typeof entry === "object" && entry.url) ? entry.url : path.basename(artifactPath);
    const sha512 = hashFile(artifactPath, "sha512", "base64");
    const sha256 = hashFile(artifactPath, "sha256", "hex");
    return {
      url,
      sha512,
      sha256,
      size: stat.size,
      arch: typeof entry === "object" ? (entry.arch ?? "x64") : "x64",
    };
  });

  let integrity = null;
  if (options.resourcesDir) {
    const coverage = verifyFusionManifestCoverage(options.resourcesDir);
    const manifestPath = path.join(options.resourcesDir, "integrity-manifest.json");
    integrity = {
      covered: coverage.ok,
      percent: coverage.percent,
      fileCount: coverage.total,
      manifestSha256: hashFile(manifestPath, "sha256", "hex"),
    };
  }

  const primary = files[0];
  const ymlLines = [
    `version: ${options.version}`,
    "files:",
    ...files.flatMap((file) => [
      `  - url: ${file.url}`,
      `    sha512: ${file.sha512}`,
      `    size: ${file.size}`,
    ]),
    `path: ${primary.url}`,
    `sha512: ${primary.sha512}`,
    `releaseDate: '${releaseDate}'`,
    "",
  ];
  const yml = ymlLines.join("\n");

  const jsonMetadata = {
    schema: "ef-update-feed@1",
    version: options.version,
    channel,
    releaseDate,
    path: primary.url,
    sha512: primary.sha512,
    files,
    integrity,
  };

  let ymlPath = null;
  let jsonPath = null;
  if (options.outputDir) {
    ensureDir(options.outputDir);
    ymlPath = path.join(options.outputDir, `${channel}.yml`);
    jsonPath = path.join(options.outputDir, `${channel}.json`);
    fs.writeFileSync(ymlPath, yml, "utf8");
    fs.writeFileSync(jsonPath, `${JSON.stringify(jsonMetadata, null, 2)}\n`, "utf8");
  }

  return {
    ok: true,
    version: options.version,
    channel,
    yml,
    json: jsonMetadata,
    ymlPath,
    jsonPath,
  };
}

function parseArgs(argv) {
  let version = "";
  const artifacts = [];
  let outputDir = "";
  let resourcesDir = "";
  let channel = "latest";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version" && argv[i + 1]) {
      version = argv[++i];
    } else if (arg === "--artifact" && argv[i + 1]) {
      artifacts.push(path.resolve(argv[++i]));
    } else if ((arg === "--output" || arg === "--output-dir") && argv[i + 1]) {
      outputDir = path.resolve(argv[++i]);
    } else if (arg === "--resources-dir" && argv[i + 1]) {
      resourcesDir = path.resolve(argv[++i]);
    } else if (arg === "--channel" && argv[i + 1]) {
      channel = argv[++i];
    }
  }
  return { version, artifacts, outputDir, resourcesDir, channel };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2));
  const res = generateUpdateFeed({
    version: args.version,
    artifacts: args.artifacts,
    outputDir: args.outputDir || undefined,
    resourcesDir: args.resourcesDir || undefined,
    channel: args.channel,
  });
  console.log(JSON.stringify({ ok: res.ok, version: res.version, ymlPath: res.ymlPath, jsonPath: res.jsonPath, integrity: res.json.integrity }, null, 2));
}

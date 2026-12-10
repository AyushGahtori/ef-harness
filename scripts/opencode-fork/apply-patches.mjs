#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { applyEdit, createStore, PatchError } from "./engine.mjs"
import { FORK_PATCHES, OPENCODE_UPSTREAM_COMMIT, OPENCODE_UPSTREAM_VERSION } from "./patches.mjs"

const RECEIPT = ".ef-fork-patches.json"

/**
 * Applies F1–F13 to an OpenCode v2.4.5 checkout. Idempotent: a second run writes nothing, because every edit
 * already carries its markers. A missing or moved upstream anchor throws a PatchError with the patch id and file.
 *
 * @param {string} targetRoot
 * @param {{ dryRun?: boolean, force?: boolean }} [options]
 */
export function applyForkPatches(targetRoot, options = {}) {
  const dryRun = options.dryRun === true
  const force = options.force === true
  if (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
    throw new Error(`Target OpenCode directory does not exist: ${targetRoot}`)
  }
  const pkgPath = path.join(targetRoot, "package.json")
  if (!force && fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
    if (pkg.version && pkg.version !== OPENCODE_UPSTREAM_VERSION) {
      throw new Error(`Expected OpenCode ${OPENCODE_UPSTREAM_VERSION}, got ${pkg.version} (pass --force to override)`)
    }
  }

  // Pass 1 validates every edit against an in-memory overlay, so a moved upstream anchor throws before any file
  // is written. Pass 2 applies the same edits to disk in the same order.
  const overlay = new Map()
  const planned = []
  for (const patch of FORK_PATCHES) {
    for (const edit of patch.edits) {
      const result = applyEdit(patch, edit, createStore(targetRoot, { overlay }), { write: true })
      planned.push({ id: patch.id, name: patch.name, file: edit.file, status: result.status, changed: result.changed })
    }
  }
  if (dryRun) {
    return { ok: true, dryRun: true, targetRoot, applied: planned, changedFiles: planned.filter((a) => a.changed).map((a) => a.file), receiptPath: null }
  }
  const applied = []
  for (const patch of FORK_PATCHES) {
    for (const edit of patch.edits) {
      const result = applyEdit(patch, edit, createStore(targetRoot), { write: true })
      applied.push({ id: patch.id, name: patch.name, file: edit.file, status: result.status, changed: result.changed })
    }
  }

  // Deterministic receipt (no timestamp), so an idempotent re-run leaves the tree byte-identical.
  const receiptPath = path.join(targetRoot, RECEIPT)
  const receipt = `${JSON.stringify(
    {
      upstreamVersion: OPENCODE_UPSTREAM_VERSION,
      upstreamCommit: OPENCODE_UPSTREAM_COMMIT,
      patches: FORK_PATCHES.map((p) => ({
        id: p.id,
        name: p.name,
        files: p.edits.map((e) => e.file),
      })),
    },
    null,
    2,
  )}\n`
  if (!dryRun) {
    const current = fs.existsSync(receiptPath) ? fs.readFileSync(receiptPath, "utf8") : ""
    if (current !== receipt) fs.writeFileSync(receiptPath, receipt, "utf8")
  }
  return {
    ok: true,
    dryRun,
    targetRoot,
    applied,
    changedFiles: applied.filter((a) => a.changed).map((a) => a.file),
    receiptPath,
  }
}

function parseArgs(argv) {
  let target
  let dryRun = false
  let force = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--target" && argv[i + 1]) {
      target = path.resolve(argv[i + 1])
      i += 1
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "--force") {
      force = true
    } else if (!arg.startsWith("-")) {
      target = path.resolve(arg)
    }
  }
  return { target, dryRun, force }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { target, dryRun, force } = parseArgs(process.argv.slice(2))
  if (!target) {
    console.error("Usage: node scripts/opencode-fork/apply-patches.mjs --target <opencode-dir> [--dry-run] [--force]")
    process.exit(2)
  }
  try {
    const res = applyForkPatches(target, { dryRun, force })
    console.log(JSON.stringify({ ok: res.ok, dryRun: res.dryRun, targetRoot: res.targetRoot, changedFiles: res.changedFiles }, null, 2))
  } catch (error) {
    if (error instanceof PatchError) {
      console.error(`apply-patches: ${error.message}`)
      process.exit(1)
    }
    throw error
  }
}

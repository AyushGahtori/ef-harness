#!/usr/bin/env node
// Looks through the folders about to be uploaded for keys and for this run's own passwords. A file that holds one is
// deleted, so the upload that follows cannot publish it, and the step fails.
//   node scripts/ci/check-artifacts.mjs [--secrets <file, one value per line>] <folder>...
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const at = args.indexOf("--secrets");
const secretsFile = at >= 0 ? args.splice(at, 2)[1] : undefined;
const values = secretsFile && fs.existsSync(secretsFile) ? fs.readFileSync(secretsFile, "utf8").split(/\r?\n/).filter((v) => v.length >= 8) : [];
const PATTERNS = [/\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_[A-Za-z0-9_]{40,}/, /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}/, /\bAIza[A-Za-z0-9_-]{35}/, /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----\s*[A-Za-z0-9+/]{40}/];
const BINARY = /\.(exe|blockmap|png|jpg|zip)$/i;

let checked = 0;
let bad = 0;
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (!BINARY.test(entry.name)) {
      checked += 1;
      const text = fs.readFileSync(full, "utf8");
      if (values.some((v) => text.includes(v)) || PATTERNS.some((p) => p.test(text))) {
        bad += 1;
        fs.rmSync(full);
        console.log(`::error::removed before upload, it holds a secret: ${full}`);
      }
    }
  }
};
for (const dir of args) if (fs.existsSync(dir)) walk(dir);
console.log(`checked ${checked} text files against ${PATTERNS.length} key patterns and ${values.length} run secrets; removed ${bad}`);
process.exit(bad === 0 ? 0 : 1);

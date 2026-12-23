import type { BenchmarkApp } from "../types.js";

const PACKAGE_JSON = JSON.stringify(
  {
    name: "invoice-cli",
    private: true,
    type: "module",
    bin: {
      "invoice-cli": "./bin/invoice-cli.mjs",
    },
    scripts: {
      test: "node --test tests/cli.test.mjs",
    },
  },
  null,
  2,
) + "\n";

const PARSER_MJS = `export function parseCsv(raw) {
  if (typeof raw !== "string") return [];
  const lines = raw
    .split(/\\r?\\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return [];
  const start = /^item\\s*,/i.test(lines[0]) ? 1 : 0;
  const rows = [];
  for (let i = start; i < lines.length; i += 1) {
    const parts = lines[i].split(",").map((part) => part.trim());
    if (parts.length !== 3) {
      throw new Error(\`Malformed CSV on line \${i + 1}\`);
    }
    const [item, qtyRaw, unitCentsRaw] = parts;
    const qty = Number(qtyRaw);
    const unitCents = Number(unitCentsRaw);
    if (!item || !Number.isInteger(qty) || qty <= 0 || !Number.isInteger(unitCents) || unitCents < 0) {
      throw new Error(\`Invalid line item on line \${i + 1}\`);
    }
    rows.push({ item, qty, unitCents });
  }
  return rows;
}
`;

const CALCULATOR_MJS = `export function roundHalfAway(value) {
  return value >= 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
}

export function calculateInvoice(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const taxPct = Number(options.taxPct ?? 0);
  const discountPct = Number(options.discountPct ?? 0);
  if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 100) {
    throw new Error("taxPct must be between 0 and 100");
  }
  if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {
    throw new Error("discountPct must be between 0 and 100");
  }
  let subtotalCents = 0;
  for (const row of list) {
    subtotalCents += row.qty * row.unitCents;
  }
  const discountCents = roundHalfAway((subtotalCents * discountPct) / 100);
  const taxableCents = subtotalCents - discountCents;
  const taxCents = roundHalfAway((taxableCents * taxPct) / 100);
  const totalCents = taxableCents + taxCents;
  return {
    lineCount: list.length,
    subtotalCents,
    discountCents,
    taxCents,
    totalCents,
  };
}
`;

const FORMAT_MJS = `function formatMoney(cents) {
  return \`$\${(cents / 100).toFixed(2)}\`;
}

export function formatInvoice(summary, format = "text") {
  if (format === "json") {
    return JSON.stringify(summary);
  }
  return [
    \`Lines: \${summary.lineCount}\`,
    \`Subtotal: \${formatMoney(summary.subtotalCents)}\`,
    \`Discount: -\${formatMoney(summary.discountCents)}\`,
    \`Tax: \${formatMoney(summary.taxCents)}\`,
    \`Total: \${formatMoney(summary.totalCents)}\`,
  ].join("\\n");
}
`;

const CLI_BIN_MJS = `#!/usr/bin/env node
import fs from "node:fs";
import { parseCsv } from "../src/parser.mjs";
import { calculateInvoice } from "../src/calculator.mjs";
import { formatInvoice } from "../src/format.mjs";

export function runCli(argv, io = { stdout: (s) => process.stdout.write(s + "\\n"), stderr: (s) => process.stderr.write(s + "\\n") }) {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.stdout("Usage: invoice-cli --file <csv> [--tax <pct>] [--discount <pct>] [--json]");
    return 0;
  }
  let file = "";
  let taxPct = 0;
  let discountPct = 0;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--file" && argv[i + 1]) {
      file = argv[i + 1];
      i += 1;
    } else if (arg === "--tax" && argv[i + 1]) {
      taxPct = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--discount" && argv[i + 1]) {
      discountPct = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--json") {
      json = true;
    } else {
      io.stderr(\`Unknown argument: \${arg}\`);
      return 1;
    }
  }
  if (!file) {
    io.stderr("Missing required --file argument");
    return 1;
  }
  if (!fs.existsSync(file)) {
    io.stderr(\`File not found: \${file}\`);
    return 1;
  }
  try {
    const raw = fs.readFileSync(file, "utf8");
    const items = parseCsv(raw);
    const summary = calculateInvoice(items, { taxPct, discountPct });
    io.stdout(formatInvoice(summary, json ? "json" : "text"));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const isDirect = process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\\\", "/"));
if (isDirect) {
  process.exitCode = runCli(process.argv.slice(2));
}
`;

const CLI_TEST_MJS = `import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCsv } from "../src/parser.mjs";
import { calculateInvoice } from "../src/calculator.mjs";
import { runCli } from "../bin/invoice-cli.mjs";

const rows = parseCsv("item,qty,unit_cents\\nPen,2,150\\nBook,1,1200\\n");
assert.equal(rows.length, 2);
const total = calculateInvoice(rows, { taxPct: 10 });
assert.equal(total.subtotalCents, 1500);
assert.equal(total.taxCents, 150);
assert.equal(total.totalCents, 1650);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inv-cli-"));
try {
  const csvPath = path.join(dir, "sample.csv");
  fs.writeFileSync(csvPath, "item,qty,unit_cents\\nNotebook,3,500\\n", "utf8");
  const out = [];
  const err = [];
  const code = runCli(["--file", csvPath, "--tax", "10", "--json"], {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  assert.equal(code, 0);
  assert.equal(err.length, 0);
  const parsed = JSON.parse(out.join("\\n"));
  assert.equal(parsed.totalCents, 1650);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
`;

export const cliToolApp: BenchmarkApp = {
  id: "05-cli-tool",
  name: "Command-Line Invoice Calculator",
  projectKind: "cli_tool",
  description: "Node.js CLI tool parsing CSV invoice rows, applying integer-cent discounts/tax, and printing text or strict JSON.",
  deps: [],
  baseFiles: {
    "README.md": "# Invoice CLI\n",
  },
  files: {
    "package.json": PACKAGE_JSON,
    "src/parser.mjs": PARSER_MJS,
    "src/calculator.mjs": CALCULATOR_MJS,
    "src/format.mjs": FORMAT_MJS,
    "bin/invoice-cli.mjs": CLI_BIN_MJS,
    "tests/cli.test.mjs": CLI_TEST_MJS,
  },
  features: [
    {
      id: "F-CliCalc",
      title: "Parse CSV rows and calculate invoice totals",
      requirements: [
        { id: "REQ-cli-parse", title: "Parse CSV", text: "Parse CSV items cleanly including empty input." },
        { id: "REQ-cli-calc", title: "Calculate totals", text: "Calculate subtotal, discount, tax and total in integer cents." },
      ],
    },
    {
      id: "F-CliRunner",
      title: "Run CLI with flags and clean JSON output",
      requirements: [
        { id: "REQ-cli-bin", title: "CLI exit codes and JSON stdout", text: "Support --help, --file, --tax, --json with clean exit codes." },
      ],
    },
  ],
  tasks: [
    {
      id: "T-cli-calc",
      featureId: "F-CliCalc",
      title: "Implement CSV parser, calculator and formatter",
      writeScope: ["src/parser.mjs", "src/calculator.mjs", "src/format.mjs"],
      touches: ["money"],
      exports: ["parseCsv", "roundHalfAway", "calculateInvoice", "formatInvoice"],
      requirementIds: ["REQ-cli-parse", "REQ-cli-calc"],
      taskType: "leaf",
    },
    {
      id: "T-cli-bin",
      featureId: "F-CliRunner",
      title: "Build CLI entry point and test suite",
      writeScope: ["package.json", "bin/invoice-cli.mjs", "tests/cli.test.mjs"],
      touches: ["money"],
      exports: ["runCli"],
      requirementIds: ["REQ-cli-bin"],
      dependsOn: ["T-cli-calc"],
      taskType: "feature_integration",
    },
  ],
  checks: [
    {
      id: "chk-cli-calc-visible",
      featureId: "F-CliCalc",
      requirementIds: ["REQ-cli-calc"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "src/calculator.mjs",
      exportName: "calculateInvoice",
      input: JSON.stringify([[{ item: "Widget", qty: 2, unitCents: 250 }], { taxPct: 10 }]),
      expected: JSON.stringify({ lineCount: 1, subtotalCents: 500, discountCents: 0, taxCents: 50, totalCents: 550 }),
      assertion: "expect(calculateInvoice([{ item: 'Widget', qty: 2, unitCents: 250 }], { taxPct: 10 }).totalCents).toBe(550)",
    },
    {
      id: "chk-cli-parse-empty-sealed",
      featureId: "F-CliCalc",
      requirementIds: ["REQ-cli-parse"],
      visibility: "held_back",
      diversity: "boundary",
      kind: "unit",
      entryPoint: "src/parser.mjs",
      exportName: "parseCsv",
      input: JSON.stringify([""]),
      expected: "[]",
      assertion: 'expect(parseCsv("")).toEqual([])',
    },
    {
      id: "chk-cli-help-journey",
      featureId: "F-CliRunner",
      requirementIds: ["REQ-cli-bin"],
      visibility: "visible",
      kind: "unit",
      entryPoint: "bin/invoice-cli.mjs",
      exportName: "runCli",
      input: JSON.stringify([["--help"]]),
      expected: "0",
      assertion: 'expect(runCli(["--help"])).toBe(0)',
      gate: "feature_journey",
    },
  ],
};

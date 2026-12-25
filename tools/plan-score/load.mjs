// Reads a rendered plan folder and a project's state.db into one plain object. Writes to neither: the database is
// copied to a temporary folder first, so that not even SQLite's side files appear beside the original.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function readPlans(dir, prefix = "") {
  const out = {};
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, readPlans(dir, rel));
    else if (/\.(md|json|sql|mmd)$/i.test(entry.name)) out[rel] = fs.readFileSync(path.join(dir, rel), "utf8").replace(/\r\n/g, "\n");
  }
  return out;
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Null when there is no database or it cannot be read; then what only it holds is "not checked". */
export function readDb(file) {
  if (!file || !fs.existsSync(file)) return null;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-score-"));
  let db;
  try {
    const copy = path.join(scratch, "state.db");
    fs.copyFileSync(file, copy);
    if (fs.existsSync(`${file}-wal`)) fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
    db = new DatabaseSync(copy, { readOnly: true });
    const rows = (sql) => {
      try {
        return db.prepare(sql).all();
      } catch {
        return null;
      }
    };
    const meta = rows("SELECT key, value FROM meta");
    const nodes = rows("SELECT id, kind, title, text, fields FROM nodes WHERE status = 'active'");
    if (meta === null && nodes === null) return null;
    return {
      meta: Object.fromEntries((meta ?? []).map((row) => [row.key, row.value])),
      nodes: (nodes ?? []).map((row) => ({ ...row, fields: parse(row.fields) ?? {} })),
      // Calls made through a recorded model session, and what they cost in tokens.
      turns: rows("SELECT input_tokens AS input, output_tokens AS output FROM model_session_turns WHERE role = 'assistant'"),
    };
  } catch {
    return null;
  } finally {
    db?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** "## Task 012 ...": the rendered task files, the only place the setup tasks and their waves are written out. */
function taskDocs(files) {
  return Object.entries(files)
    .filter(([name]) => /^tasks\/.+\.md$/.test(name))
    .map(([file, text]) => {
      const head = /Task ID & Wave: Task (\d+) \/ wave (\d+) \(([^)]+)\)/.exec(text);
      const depends = /^- Depends On:(.*)$/m.exec(text)?.[1] ?? "";
      const goal = /#### Goal\n+([\s\S]*?)(?=\n####|$)/.exec(text)?.[1]?.trim() ?? "";
      const scope = /#### Scope And Implementation Requirements\n+([\s\S]*?)(?=\n####|$)/.exec(text)?.[1] ?? "";
      return {
        file,
        text,
        id: head?.[3] ?? path.basename(file, ".md"),
        wave: head ? Number(head[2]) : null,
        dependsOn: [...depends.matchAll(/Task \d+ \(([^)]+)\)/g)].map((match) => match[1]),
        goal,
        scope,
        steps: [...scope.matchAll(/^- \[ \].*?\(`([^`]+)`\)/gm)].map((match) => match[1]),
        writes: [...(/^- Owned Write Scope:(.*)$/m.exec(text)?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]),
      };
    });
}

/** features/F-*.json: the feature planner's own answer. */
function features(files) {
  return Object.entries(files)
    .filter(([name]) => /^features\/[^/]+\.json$/.test(name))
    .flatMap(([file, text]) => {
      const data = parse(text);
      if (!data?.featureId) return [];
      const tasks = [...(data.tasks ?? []), ...(data.integration ? [data.integration] : [])];
      return [{ file, id: data.featureId, tasks, journey: data.journey ?? [], journeyCheck: data.journeyCheck ?? null, groups: data.requirementGroups ?? [] }];
    });
}

/** HTTP contracts: from the database, else from the sections of docs/api.md. */
function contracts(db, files) {
  const fromDb = (db?.nodes ?? []).flatMap((node) => {
    const f = node.fields;
    const route = f.route ?? f.path;
    if (node.kind !== "contract" || typeof route !== "string" || !route.startsWith("/") || !f.method) return [];
    const statuses = (f.statuses ?? f.errors ?? []).map((item) => Number(item.code ?? item)).filter(Number.isFinite);
    return [{ id: node.id, method: f.method, path: route, feature: f.producer ?? f.feature ?? f.ownerId ?? null, request: f.request_type ?? f.request ?? "", response: f.response_type ?? f.response ?? "", statuses, stub: !f.statuses }];
  });
  if (fromDb.length > 0) return fromDb;
  return (files["docs/api.md"] ?? "").split(/^### /m).slice(1).flatMap((section) => {
    const head = /^(GET|POST|PUT|PATCH|DELETE) (\/\S+)/.exec(section);
    if (!head) return [];
    const block = (name) => new RegExp(`\\n${name}:\\n+\`\`\`\\w*\\n([\\s\\S]*?)\\n\`\`\``).exec(section)?.[1] ?? "";
    const statuses = [...section.matchAll(/^\| (\d{3}) \|/gm)].map((match) => Number(match[1]));
    return [{ id: `${head[1]} ${head[2]}`, method: head[1], path: head[2], feature: /^Producer: (\S+)/m.exec(section)?.[1] ?? null, request: block("Request"), response: block("Response"), statuses, stub: false }];
  });
}

/** Table name to column names, from schema.sql. */
function tables(files) {
  const out = {};
  for (const match of (files["schema.sql"] ?? "").matchAll(/CREATE TABLE(?: IF NOT EXISTS)? ["`]?(\w+)["`]?\s*\(([\s\S]*?)\n\s*\)\s*;/gi)) {
    out[match[1]] = match[2]
      .split("\n")
      .map((line) => /^\s*["`]?(\w+)["`]?\s+\w/.exec(line)?.[1])
      .filter((name) => name && !/^(primary|foreign|unique|check|constraint)$/i.test(name));
  }
  return out;
}

export function loadPlan(plansDir, dbPath) {
  const files = readPlans(plansDir);
  const db = readDb(dbPath);
  const snapshot = parse(db?.meta.pipeline_plan_snapshot ?? "");
  const product = parse(db?.meta.product_plan ?? "");
  return {
    files,
    db,
    snapshot,
    product: product?.plan ?? (product?.capabilities ? product : null),
    features: features(files),
    taskDocs: taskDocs(files),
    contracts: contracts(db, files),
    tables: tables(files),
  };
}

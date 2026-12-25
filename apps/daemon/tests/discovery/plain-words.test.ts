// covers: AREA-DISCOVERY — every built-in question is in words a person who cannot program understands
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mappedCriterionIds, type DecisionRecord } from "@ef-harness/discovery";
import { SHOP_WORDING } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { buildCatalogPack } from "../../src/discovery/discovery-catalog.js";
import { tryLoadCorpusBundle } from "../../src/discovery/discovery-controller-support.js";
import { BUILTIN_CRITERIA } from "../../src/discovery/discovery-readiness.js";

/** Words for people who build software. A baker is shown none of them. */
const EXPERT =
  /web ?hooks?|idempoten|tenan|immutab|dead.?letter|schema|cach(?:e|ing)|payload|token|\bMFA\b|\beval\b|fixture|\bchoosing\b|\bAPI\b|\bRPC\b|OpenAPI|SQL|Postgres|\bSDK\b|\bCSP\b|\bIPC\b|\bPWA\b|Electron|DPAPI|keychain|stdout|stderr|daemon|manifest|service worker|content script|WCAG|\bSSR\b|\bSEO\b|GDPR|CCPA|\bPII\b|prorat|dunning|OAuth|\bSSO\b|\bRAG\b|\bLLM\b|halluci|egress|queue|back ?end|front ?end|redirect|server-side|proxy|\bJSON\b|\bCSV\b|deploy|migrat|\bRPO\b|\bRTO\b|\bDR\b|\bCLI\b|telemetry|Sentry|latency|paginat|virtuali|viewport|breakpoint|exit code|endpoint|optimistic|\bsession\b|authenticat|\bauth\b|config|environment|credential|encrypt|retry|retries|\brows?\b|workspace|native|framework|runtime|repository|\bstack\b|\bscope\b|\b\w+_\w+\b|\bUTC\b|integer|float|sandbox|\bDOM\b|route|render|indexable|static|hybrid|\bscripts?\b|\bMVP\b|database|server\b|opt.?out|anonymi|actor|audit|concurren|compliance|boundar|invalidat|\bTTL\b|quota|provider|async|sync\b|syncing/i;

interface PackQuestion {
  readonly criterion: string;
  readonly options: readonly string[];
}

/** Short names that are also ordinary words when written small ("the rest"). */
const EXPERT_NAMES = /\bREST\b/;
const expertWord = (line: string): string | undefined => (EXPERT.exec(line) ?? EXPERT_NAMES.exec(line))?.[0];

/** The first criterion and the option ids of each question. Some packs use YAML that EF's strict reader does not. */
function packQuestions(yaml: string): PackQuestion[] {
  return yaml.replaceAll("\r", "").split(/^ {2}- id: /m).slice(1).map((chunk) => {
    const criterion = /\n {4}criteria:\n {6}- ([\w.]+)/.exec(chunk)?.[1] ?? "";
    const options = /\n {4}options:\n([\s\S]*?)(?:\n {4}\w|$)/.exec(chunk)?.[1] ?? "";
    return { criterion, options: [...options.matchAll(/^ {6}- id: (\w+)/gm)].map((match) => match[1]!) };
  });
}

const all = [...new Set([...mappedCriterionIds(), ...Object.keys(BUILTIN_CRITERIA), ...(tryLoadCorpusBundle()?.questions ?? []).map((q) => q.criteria[0]!)])];
const catalog = buildCatalogPack(all.map((criterion) => ({ fields: { criterion } }) as unknown as DecisionRecord));

describe("the built-in questions", () => {
  it("have plain words for every question in every pack file, loaded today or not", () => {
    const root = fileURLToPath(new URL("../../../../corpus/packs", import.meta.url));
    const questions = fs
      .readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".yaml") && !/manifest|activation-table/.test(file))
      .flatMap((file) => packQuestions(fs.readFileSync(path.join(root, file), "utf8")));
    expect(questions.length).toBeGreaterThanOrEqual(87);
    const found: string[] = [];
    for (const question of questions) {
      const words = SHOP_WORDING[question.criterion];
      const missing = question.options.filter((id) => words?.options[id] === undefined);
      expect(question.options.length, question.criterion).toBeGreaterThan(1);
      if (!words || missing.length > 0) found.push(`${question.criterion}: no plain words for ${words ? missing.join(", ") : "it"}`);
      for (const line of words ? [words.label, words.question, words.why, ...Object.values(words.options)] : []) {
        const word = expertWord(line);
        if (word) found.push(`${question.criterion}: ${word} in "${line}"`);
      }
    }
    expect(found).toEqual([]);
  });

  it("are all in the catalog", () => {
    expect(catalog.questions.length).toBe(all.length);
  });

  it("use no expert words in anything a person reads", () => {
    const found: string[] = [];
    for (const question of catalog.questions) {
      const entry = catalog.depthCatalog.find((item) => item.criterionId === question.targetCriteria[0])!;
      const shown = [question.text, question.whyAsking ?? "", entry.label, ...question.options.map((o) => o.label), ...entry.recommendations.map((r) => r.rationale)];
      for (const line of shown) {
        const word = expertWord(line);
        if (word) found.push(`${question.targetCriteria[0]!}: ${word} in "${line}"`);
      }
    }
    expect(found).toEqual([]);
  });
});

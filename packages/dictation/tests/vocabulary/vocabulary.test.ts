// covers: AREA-DICTATION — TwoOccurrenceCorrectionLearner
// covers: AREA-DICTATION — WhisperInitialPromptBuilder
// covers: AREA-DICTATION — ProjectVerifiedSpokenIdNormalizer
// covers: AREA-DICTATION — ProjectDictationVocabularyManager
// covers: AREA-DICTATION — Whisper GPT-2 BPE
import { describe, expect, it } from "vitest";
import { CARRY_INITIAL_PROMPT_FLAG, FrozenGlobalVocabularyStore, GLOBAL_PROJECT_ID, GlobalBrokerVocabularyDriver, MemoryProjectStateCatalog, MemoryVocabularyStore, ProjectVerifiedSpokenIdNormalizer, TwoOccurrenceCorrectionLearner, VOCABULARY_PIPELINE_BUDGET_MS, WHISPER_PROMPT_TOKEN_LIMIT, WhisperInitialPromptBuilder, countWhisperBpeTokens, createProjectDictationVocabularyManager, encodeWhisperBpe, type VocabularyEntry, warmWhisperBpe } from "../../src/vocabulary/index.js";
import { entry, fixedClock } from "./fixtures.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb } from "@ef-harness/db";

describe("correction-learner", () => {
function learn(store: MemoryVocabularyStore) {
  return new TwoOccurrenceCorrectionLearner(store, fixedClock);
}

describe("TwoOccurrenceCorrectionLearner", () => {
  it("ignores a single accidental typo and promotes on the second distinct occurrence", () => {
    const store = new MemoryVocabularyStore();
    const learner = learn(store);
    const once = learner.observeCorrection({
      projectId: "kitchen",
      heard: "order",
      corrected: "odrer",
      occurrenceId: "turn-typo",
    });
    expect(once.promoted).toBe(false);
    expect(once.occurrence_count).toBe(1);
    expect(learner.apply("kitchen", "order the menu").text).toBe("order the menu");

    const replay = learner.observeCorrection({
      projectId: "kitchen",
      heard: "order",
      corrected: "odrer",
      occurrenceId: "turn-typo",
    });
    expect(replay.occurrence_count).toBe(1);
    expect(replay.promoted).toBe(false);

    const first = learner.observeCorrection({
      projectId: "kitchen",
      heard: "super base",
      corrected: "Supabase",
      occurrenceId: "turn-1",
    });
    expect(first.promoted).toBe(false);
    expect(learner.apply("kitchen", "open super base").text).toBe("open super base");
    const second = learner.observeCorrection({
      projectId: "kitchen",
      heard: "super base",
      corrected: "Supabase",
      occurrenceId: "turn-2",
    });
    expect(second.promoted).toBe(true);
    expect(second.occurrence_count).toBe(2);
    const draft = learner.apply("kitchen", "open super base now");
    expect(draft.text).toBe("open Supabase now");
    expect(draft.spans[0]?.tooltip).toBe("Auto-corrected from 'super base' · Undo");
    expect(draft.undo(draft.spans[0]?.id ?? "").text).toBe("open super base now");

    const stored = store.get("kitchen", "Supabase");
    expect(stored?.source).toBe("user_correction");
    expect(stored?.weight).toBeGreaterThanOrEqual(800);
    expect(stored?.correction_from).toBe("super base");
  });

  it("preserves developer casing and does not retitle the rest of the sentence", () => {
    const store = new MemoryVocabularyStore();
    const learner = learn(store);
    const pairs = [
      ["post grass", "Postgres"],
      ["vite", "Vite"],
      ["oauth", "OAuth"],
      ["sqlite", "SQLite"],
      ["next js", "Next.js"],
      ["tee rpc", "tRPC"],
      ["prisma", "Prisma"],
      ["post gre sql", "PostgreSQL"],
    ] as const;
    for (const [heard, corrected] of pairs) {
      learner.observeCorrection({ projectId: "kitchen", heard, corrected, occurrenceId: `${corrected}-1` });
      learner.observeCorrection({ projectId: "kitchen", heard, corrected, occurrenceId: `${corrected}-2` });
    }
    const draft = learner.apply(
      "kitchen",
      "vite ships oauth tokens into sqlite and next js with tee rpc plus prisma post gre sql",
    );
    expect(draft.text).toBe(
      "Vite ships OAuth tokens into SQLite and Next.js with tRPC plus Prisma PostgreSQL",
    );
    expect(draft.text).not.toMatch(/Oauth|Sqlite|Vite Ships/);
    for (const span of draft.spans) {
      expect(span.tooltip).toBe(`Auto-corrected from '${span.heard}' · Undo`);
    }
  });

  it("permanently honors a suppressed deletion", () => {
    const store = new MemoryVocabularyStore();
    const learner = learn(store);
    learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "a",
    });
    learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "b",
    });
    const row = store.get("kitchen", "Postgres");
    expect(row).not.toBeNull();
    if (!row) return;
    store.upsert({ ...row, suppressed: true });
    const again = learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "c",
    });
    expect(again.ignoredBecauseSuppressed).toBe(true);
    expect(again.promoted).toBe(false);
    learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "d",
    });
    expect(learner.apply("kitchen", "use post grass").text).toBe("use post grass");
    expect(store.get("kitchen", "Postgres")?.suppressed).toBe(true);
  });

  it("leaves a one-off typo out of the whisper prompt", () => {
    const store = new MemoryVocabularyStore();
    const learner = learn(store);
    learner.observeCorrection({
      projectId: "kitchen",
      heard: "order",
      corrected: "odrer",
      occurrenceId: "once",
    });
    const prompt = new WhisperInitialPromptBuilder().build({
      projectId: "kitchen",
      entries: store.list(),
    });
    expect(prompt.terms).not.toContain("odrer");
  });
});
});

describe("prompt-builder", () => {
describe("WhisperInitialPromptBuilder", () => {
  it("caps 800 terms at 224 BPE tokens, lowest weight first, and carries the initial prompt", () => {
    warmWhisperBpe();
    const entries = Array.from({ length: 800 }, (_, index) => {
      const term = `Qzx${String(index).padStart(4, "0")}abcdefghijKLMNOPQRST`;
      return entry({
        term,
        project_id: "kitchen",
        weight: index + 1,
        source: "entity_auto",
      });
    });
    const totalTokens = entries.reduce((sum, item) => sum + countWhisperBpeTokens(` ${item.term}`), 0);
    expect(totalTokens).toBeGreaterThanOrEqual(3_500);

    const builder = new WhisperInitialPromptBuilder();
    let prompt = builder.build({ projectId: "kitchen", entries });
    let bestMs = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 7; run += 1) {
      const started = performance.now();
      prompt = builder.build({ projectId: "kitchen", entries });
      bestMs = Math.min(bestMs, performance.now() - started);
    }

    expect(prompt.tokenCount).toBeLessThanOrEqual(WHISPER_PROMPT_TOKEN_LIMIT);
    expect(prompt.tokenCount).toBe(prompt.tokenIds.length);
    expect([...prompt.tokenIds]).toEqual([...encodeWhisperBpe(prompt.text)]);
    expect(prompt.carryInitialPrompt).toBe(true);
    expect(prompt.flag).toBe(CARRY_INITIAL_PROMPT_FLAG);
    expect(prompt.args).toEqual(["--prompt", prompt.text, CARRY_INITIAL_PROMPT_FLAG]);
    expect(prompt.terms.length).toBeGreaterThan(0);
    expect(prompt.terms.length).toBeLessThan(800);

    const heaviest = entries[799]?.term;
    expect(heaviest).toBeDefined();
    expect(prompt.terms.at(-1)).toBe(heaviest);
    expect(prompt.text.endsWith(heaviest ?? "")).toBe(true);
    const weightOf = new Map(entries.map((item) => [item.term, item.weight]));
    for (let index = 1; index < prompt.terms.length; index += 1) {
      const previous = weightOf.get(prompt.terms[index - 1] ?? "") ?? 0;
      const current = weightOf.get(prompt.terms[index] ?? "") ?? 0;
      expect(current).toBeGreaterThanOrEqual(previous);
    }
    expect(bestMs).toBeLessThan(VOCABULARY_PIPELINE_BUDGET_MS);
  });

  it("ranks focused canvas terms above corrections, entities, tech stack, and older terms", () => {
    warmWhisperBpe();
    const builder = new WhisperInitialPromptBuilder();
    const prompt = builder.build({
      projectId: "kitchen",
      focusTerms: ["DietaryTag"],
      neighborTerms: ["Allergen"],
      entries: [
        entry({ term: "OldName", project_id: "kitchen", source: "user_manual", weight: 900 }),
        entry({ term: "Playwright", project_id: "kitchen", source: "tech_stack", weight: 300 }),
        entry({ term: "MenuItem", project_id: "kitchen", source: "entity_auto", weight: 500 }),
        entry({
          term: "Supabase",
          project_id: "kitchen",
          source: "user_correction",
          weight: 800,
          occurrence_count: 2,
          correction_from: "super base",
        }),
        entry({ term: "DietaryTag", project_id: "kitchen", source: "entity_auto", weight: 1 }),
        entry({ term: "Allergen", project_id: "kitchen", source: "entity_auto", weight: 2 }),
        entry({ term: "GahtoriKitchen", project_id: "other", source: "entity_auto", weight: 5_000 }),
      ],
    });
    expect(prompt.terms).toEqual(["OldName", "Playwright", "MenuItem", "Supabase", "Allergen", "DietaryTag"]);
    expect(prompt.text.endsWith("Allergen DietaryTag")).toBe(true);
    expect(prompt.text.includes("GahtoriKitchen")).toBe(false);
    expect(prompt.tokenCount).toBeLessThanOrEqual(WHISPER_PROMPT_TOKEN_LIMIT);
  });

  it("keeps a focused box on the tail after a project fills the 224-token budget", () => {
    warmWhisperBpe();
    const fillers = Array.from({ length: 400 }, (_, index) =>
      entry({
        term: `Fill${String(index).padStart(4, "0")}abcdefghij`,
        project_id: "kitchen",
        source: "tech_stack",
        weight: 200 + index,
      }),
    );
    const builder = new WhisperInitialPromptBuilder();
    const prompt = builder.build({
      projectId: "kitchen",
      entries: [
        ...fillers,
        entry({ term: "DietaryTag", project_id: "kitchen", source: "user_manual", weight: 1 }),
        entry({ term: "Allergen", project_id: "kitchen", source: "user_manual", weight: 1 }),
      ],
      focusTerms: ["DietaryTag"],
      neighborTerms: ["Allergen"],
    });
    expect(prompt.tokenCount).toBeLessThanOrEqual(WHISPER_PROMPT_TOKEN_LIMIT);
    expect(prompt.terms.at(-1)).toBe("DietaryTag");
    expect(prompt.terms.at(-2)).toBe("Allergen");
    expect(prompt.terms.length).toBeLessThan(402);
    expect(prompt.args[2]).toBe("--carry-initial-prompt");
  });

  it("shares global tech terms and drops unpromoted one-off corrections", () => {
    const builder = new WhisperInitialPromptBuilder();
    const prompt = builder.build({
      projectId: "expense",
      entries: [
        entry({ term: "PostgreSQL", project_id: "", source: "tech_stack", weight: 300 }),
        entry({ term: "ExpenseCli", project_id: "expense", source: "entity_auto", weight: 500 }),
        entry({ term: "GahtoriKitchen", project_id: "kitchen", source: "entity_auto", weight: 500 }),
        entry({
          term: "odrer",
          project_id: "expense",
          source: "user_correction",
          weight: 100,
          occurrence_count: 1,
          correction_from: "order",
        }),
      ],
    });
    expect(prompt.terms).toEqual(["PostgreSQL", "ExpenseCli"]);
  });
});
});

describe("spoken-id-normalizer", () => {
function kitchenCatalog(): MemoryProjectStateCatalog {
  const catalog = new MemoryProjectStateCatalog();
  catalog.add("kitchen", "rule", "R2");
  catalog.add("kitchen", "rule", "R17");
  catalog.add("kitchen", "task", "T-42");
  for (let id = 1; id <= 15; id += 1) {
    catalog.add("kitchen", "task", `T-${id}`);
  }
  catalog.add("kitchen", "worker", "A0014");
  catalog.add("kitchen", "requirement", "REQ-3");
  return catalog;
}

describe("ProjectVerifiedSpokenIdNormalizer", () => {
  const normalizer = new ProjectVerifiedSpokenIdNormalizer(kitchenCatalog());

  it("normalizes spoken ids that exist in state.db", () => {
    expect(normalizer.normalize("kitchen", "rule seventeen").text).toBe("R17");
    expect(normalizer.normalize("kitchen", "are seventeen").text).toBe("R17");
    expect(normalizer.normalize("kitchen", "change rule two").text).toBe("change R2");
    expect(normalizer.normalize("kitchen", "open R two").text).toBe("open R2");
    expect(normalizer.normalize("kitchen", "task forty two").text).toBe("T-42");
    expect(normalizer.normalize("kitchen", "T forty two").text).toBe("T-42");
    expect(normalizer.normalize("kitchen", "agent zero zero fourteen").text).toBe("A0014");
    expect(normalizer.normalize("kitchen", "A fourteen").text).toBe("A0014");
    expect(normalizer.normalize("kitchen", "requirement three").text).toBe("REQ-3");
    expect(normalizer.normalize("kitchen", "req three").text).toBe("REQ-3");
    expect(normalizer.normalize("kitchen", "open rule seventeen and task forty two").text).toBe(
      "open R17 and T-42",
    );
  });

  it("leaves natural English and nonexistent ids untouched", () => {
    expect(normalizer.normalize("kitchen", "there are two menus").text).toBe("there are two menus");
    expect(normalizer.normalize("kitchen", "there are two tables").text).toBe("there are two tables");
    expect(normalizer.normalize("kitchen", "they are two menus").text).toBe("they are two menus");
    expect(normalizer.normalize("kitchen", "we are two menus").text).toBe("we are two menus");
    expect(normalizer.normalize("kitchen", "you are two menus").text).toBe("you are two menus");
    expect(normalizer.normalize("kitchen", "There are two menus").text).toBe("There are two menus");
    expect(normalizer.normalize("kitchen", "check task ninety nine").text).toBe("check task ninety nine");
    expect(normalizer.normalize("kitchen", "rule ninety nine").text).toBe("rule ninety nine");
    const empty = new ProjectVerifiedSpokenIdNormalizer(new MemoryProjectStateCatalog());
    expect(empty.normalize("kitchen", "there are two tables").text).toBe("there are two tables");
    expect(empty.normalize("kitchen", "are two tables").text).toBe("are two tables");
    expect(empty.normalize("kitchen", "A fourteen").text).toBe("A fourteen");
    expect(normalizer.normalize("expense", "A fourteen").text).toBe("A fourteen");
    expect(normalizer.normalize("expense", "change rule two").text).toBe("change rule two");
  });
});
});

describe("vocabulary-manager", () => {
describe("ProjectDictationVocabularyManager", () => {
  it("harvests canonical tech and symbol casing into the project vocabulary", () => {
    const manager = createProjectDictationVocabularyManager({
      clock: fixedClock,
      symbols: {
        listSymbolNames: () => [
          { term: "postgresql", kind: "library" },
          { term: "playwright", kind: "library" },
          { term: "supabase", kind: "library" },
          { term: "mailpit", kind: "library" },
          { term: "stripe", kind: "library" },
          { term: "MenuItem", kind: "symbol" },
        ],
      },
    });
    const report = manager.harvest("kitchen");
    expect(report.inserted).toEqual(["PostgreSQL", "Playwright", "Supabase", "Mailpit", "Stripe", "MenuItem"]);
    const prompt = manager.buildPrompt("kitchen");
    for (const term of ["PostgreSQL", "Playwright", "Supabase", "Mailpit", "Stripe", "MenuItem"]) {
      expect(prompt.text).toContain(term);
    }
    expect(prompt.carryInitialPrompt).toBe(true);
  });

  it("keeps project brands isolated until they are promoted to global", () => {
    const seen: string[] = [];
    const manager = createProjectDictationVocabularyManager({
      clock: fixedClock,
      whisper: {
        applyCarryInitialPrompt(prompt) {
          seen.push(prompt.text);
        },
      },
    });
    manager.addManualTerm({ projectId: "kitchen", term: "GahtoriKitchen" });
    manager.addManualTerm({ projectId: "kitchen", term: "CateringBatch" });
    manager.addManualTerm({ projectId: "expense", term: "ExpenseCli" });
    manager.addManualTerm({ projectId: GLOBAL_PROJECT_ID, term: "PostgreSQL" });
    const expense = manager.buildPrompt("expense");
    expect(expense.text).toContain("ExpenseCli");
    expect(expense.text).toContain("PostgreSQL");
    expect(expense.text).not.toContain("GahtoriKitchen");
    expect(expense.text).not.toContain("CateringBatch");
    expect(seen.at(-1)).toBe(expense.text);

    manager.promoteToGlobal({ projectId: "kitchen", term: "GahtoriKitchen" });
    const shared = manager.buildPrompt("expense");
    expect(shared.text).toContain("GahtoriKitchen");
    const listed = manager.list("expense").map((item) => `${item.scope}:${item.term}`);
    expect(listed).toContain("project:ExpenseCli");
    expect(listed).toContain("global:PostgreSQL");
    expect(listed).toContain("global:GahtoriKitchen");
    expect(listed.join(" ")).not.toContain("CateringBatch");
  });

  it("exposes list, add, remove, reset, and focus re-ranking", () => {
    const manager = createProjectDictationVocabularyManager({
      clock: fixedClock,
      canvas: {
        describeBox: (_projectId, boxId) => {
          if (boxId === "entity:DietaryTag") {
            return { terms: ["DietaryTag"], neighborTerms: ["Allergen"] };
          }
          if (boxId === "feature:CateringEmail") {
            return { terms: ["CateringEmail"], neighborTerms: ["MenuItem"] };
          }
          return null;
        },
      },
      symbols: {
        listSymbolNames: () => Array.from({ length: 180 }, (_, index) => ({
          term: `Sym${String(index).padStart(3, "0")}abcdefghij`,
          kind: "symbol" as const,
        })),
      },
    });
    manager.harvest("kitchen");
    const added = manager.addManualTerm({ projectId: "kitchen", term: "tRPC" });
    expect(added.term).toBe("tRPC");
    expect(added.source).toBe("user_manual");
    manager.focusCanvasBox("kitchen", "entity:DietaryTag");
    const dietary = manager.buildPrompt("kitchen");
    expect(dietary.tokenCount).toBeLessThanOrEqual(WHISPER_PROMPT_TOKEN_LIMIT);
    expect(dietary.terms.at(-1)).toBe("DietaryTag");
    expect(dietary.terms.at(-2)).toBe("Allergen");
    expect(dietary.args[2]).toBe("--carry-initial-prompt");

    manager.focusCanvasBox("kitchen", "feature:CateringEmail");
    const catering = manager.buildPrompt("kitchen");
    expect(catering.terms.at(-1)).toBe("CateringEmail");
    expect(catering.terms.at(-2)).toBe("MenuItem");

    manager.clearFocus("kitchen");
    manager.noteRecentlyEdited("kitchen", ["tRPC"]);
    expect(manager.buildPrompt("kitchen").terms.at(-1)).toBe("tRPC");

    const removed = manager.removeTerm({ projectId: "kitchen", term: "tRPC" });
    expect(removed?.suppressed).toBe(true);
    expect(manager.buildPrompt("kitchen").text).not.toContain("tRPC");
    manager.harvest("kitchen");
    expect(manager.store.get("kitchen", "tRPC")?.suppressed).toBe(true);

    manager.learner.observeCorrection({
      projectId: "kitchen",
      heard: "super base",
      corrected: "Supabase",
      occurrenceId: "1",
    });
    manager.learner.observeCorrection({
      projectId: "kitchen",
      heard: "super base",
      corrected: "Supabase",
      occurrenceId: "2",
    });
    const normalized = manager.normalizeTranscript("kitchen", "ship super base");
    expect(normalized.text).toBe("ship Supabase");
    expect(normalized.tooltips).toEqual(["Auto-corrected from 'super base' · Undo"]);
    expect(normalized.undoCorrection(normalized.spans[0]?.id ?? "").text).toBe("ship super base");

    manager.resetLearnedCorrections("kitchen");
    expect(manager.store.get("kitchen", "Supabase")).toBeNull();
    expect(manager.normalizeTranscript("kitchen", "ship super base").text).toBe("ship super base");
    expect(manager.list("kitchen").some((item) => item.term === "tRPC" && item.suppressed)).toBe(true);
  });

  it("runs learning and spoken-id normalization inside the 5 ms budget", () => {
    warmWhisperBpe();
    const catalog = new MemoryProjectStateCatalog();
    catalog.add("kitchen", "rule", "R17");
    catalog.add("kitchen", "task", "T-42");
    const manager = createProjectDictationVocabularyManager({ clock: fixedClock, catalog });
    manager.learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "warm",
    });
    manager.learner.observeCorrection({
      projectId: "kitchen",
      heard: "post grass",
      corrected: "Postgres",
      occurrenceId: "hot",
    });
    let bestMs = Number.POSITIVE_INFINITY;
    let spoken = manager.spokenIds.normalize("kitchen", "change rule seventeen and task forty two");
    let corrected = manager.learner.apply("kitchen", "use post grass today");
    for (let run = 0; run < 7; run += 1) {
      const started = performance.now();
      spoken = manager.spokenIds.normalize("kitchen", "change rule seventeen and task forty two");
      corrected = manager.learner.apply("kitchen", "use post grass today");
      bestMs = Math.min(bestMs, performance.now() - started);
    }
    expect(spoken.text).toBe("change R17 and T-42");
    expect(corrected.text).toBe("use Postgres today");
    expect(bestMs).toBeLessThan(VOCABULARY_PIPELINE_BUDGET_MS);
  });
});

describe("frozen global.db vocabulary adapter", () => {
  it("round-trips logical rows onto GlobalBrokerDb vocabulary columns and sidecar", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dictation-vocab-"));
    const identity = { pid: 158, processStartTime: 1, hostname: "dictation-test" };
    const original: VocabularyEntry = entry({
      term: "Postgres",
      project_id: "kitchen",
      source: "user_correction",
      weight: 800,
      correction_from: "post grass",
      occurrence_count: 2,
      occurrence_ids: ["a", "b"],
      suppressed: true,
    });
    try {
      const first = GlobalBrokerDb.open({ root, identity, now: () => 1_700_000_000_000 });
      const driver = new GlobalBrokerVocabularyDriver(first);
      const store = new FrozenGlobalVocabularyStore(driver);
      store.upsert(original);
      const frozen = driver.listVocabulary()[0];
      expect(frozen?.source).toBe("correction");
      expect(frozen?.project).toBe("kitchen");
      expect(frozen?.heard_as).toBe("post grass");
      expect(frozen?.hits).toBe(2);
      expect(frozen?.weight).toBe(800);
      first.close();

      const reopened = GlobalBrokerDb.open({ root, identity, now: () => 1_700_000_001_000 });
      const loaded = new FrozenGlobalVocabularyStore(new GlobalBrokerVocabularyDriver(reopened)).get(
        "kitchen",
        "Postgres",
      );
      reopened.close();
      expect(loaded?.source).toBe("user_correction");
      expect(loaded?.suppressed).toBe(true);
      expect(loaded?.occurrence_ids).toEqual(["a", "b"]);
      expect(loaded?.correction_from).toBe("post grass");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
});

describe("whisper-bpe", () => {
describe("Whisper GPT-2 BPE", () => {
  it("matches Whisper's gpt2 token ids instead of whitespace word counts", () => {
    warmWhisperBpe();
    expect([...encodeWhisperBpe("hello world")]).toEqual([31373, 995]);
    const spelled = "PostgreSQL";
    const tokens = countWhisperBpeTokens(spelled);
    expect(tokens).toBeGreaterThan(1);
    expect(tokens).not.toBe(spelled.split(/\s+/).length);
  });
});
});


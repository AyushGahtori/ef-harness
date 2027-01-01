// covers: AREA-PLAN — "no password wanted" is understood in any language, and in doubt the password stays
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { bakeryPlan, BAKERY_WORDS } from "../../../../packages/planner/tests/product-plan/bakery.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { makeProductPlan, type ProductPlanInput } from "../../src/pipeline/product-plan-stage.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-open-pages-"));
  const opened = openHarnessDatabases(globalDatabasePath(root), stateDatabasePath(root), "0.1.0-test");
  cleanup.push(() => {
    opened.readers.closeAll();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  bindKnowledgeGraph(opened.project).commitChangeSet({
    origin: "chat",
    author: "user",
    summary: "answer",
    nodes: [{ op: "create", id: "dec-accounts", kind: "decision", title: "Accounts", text: "Customers do not need an account", fields: { basis: "explicit" } }],
  });
  return opened.project;
}

/** A model whose answers are written in advance, and what it was asked. */
function scripted(...answers: unknown[]) {
  const asked: string[] = [];
  const gateway = {
    adapterForRole: () => ({
      completeJson: async (input: { messages: { text: string }[] }) => {
        asked.push(input.messages[0]!.text);
        return { parsed: answers.shift() ?? {} };
      },
    }),
  };
  return { gateway: gateway as never, asked, secondQuestions: () => asked.filter((text) => text.startsWith('<data source="sentence">')) };
}

const run = (stateDb: ReturnType<typeof project>, gateway: never, ownerWords: string, more: Partial<ProductPlanInput> = {}) =>
  makeProductPlan({
    stateDb,
    modelGateway: gateway,
    expandedSpec: {
      title: "Bakery",
      profile: "web_saas",
      decisions: [{ id: "dec-accounts", criterionId: "auth.accounts", title: "Accounts", value: "Customers do not need an account", basis: "explicit", specNodeId: "s" }],
    } as never,
    ownerWords,
    changes: [],
    exclusions: ["no_payments"],
    ...more,
  });

/** The plan as a model writes it when it takes these words to leave the pages open. */
const plan = (quote: string) => {
  const raw = bakeryPlan();
  raw.actors[1]!.signs_in = false;
  return { ...raw, access: [{ actor: "all", open_by: quote }] };
};
const sentOf = (message: string): { sentence: string; written_later: string[] } => JSON.parse(message.replace(/^<data source="sentence">\n|\n<\/data>$/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
const ownerSignsIn = (made: Awaited<ReturnType<typeof makeProductPlan>>) => made!.plan.actors.find((item) => item.name === "owner")!.signs_in;
const notes = (made: Awaited<ReturnType<typeof makeProductPlan>>) => made!.plan.assumptions.map((item) => `${item.text} ${item.if_wrong}`).join("\n");

// [language, an "open" sentence, its quote, a look-alike that means the opposite, its quote]
const LANGUAGES: readonly (readonly [string, string, string, string, string])[] = [
  ["English", "I want no password on any page.", "no password", "Nobody may see the orders without a password.", "without a password"],
  ["German", "Bitte ganz ohne Passwort.", "ohne Passwort", "Ohne Passwort darf niemand die Bestellungen sehen.", "Ohne Passwort"],
  ["Spanish", "No quiero contraseña en ninguna página.", "No quiero contraseña", "Nadie debe ver los pedidos sin contraseña.", "sin contraseña"],
  ["French", "Je ne veux aucun mot de passe.", "aucun mot de passe", "Personne ne doit voir les commandes sans mot de passe.", "sans mot de passe"],
  ["Hindi", "मुझे कोई पासवर्ड नहीं चाहिए।", "कोई पासवर्ड नहीं चाहिए", "बिना पासवर्ड के कोई भी ऑर्डर न देख सके।", "बिना पासवर्ड"],
  ["Arabic", "لا أريد أي كلمة مرور.", "لا أريد أي كلمة مرور", "لا يجوز لأحد رؤية الطلبات بدون كلمة مرور.", "بدون كلمة مرور"],
  ["Japanese", "パスワードはいりません。", "パスワードはいりません", "パスワードなしでは誰も注文を見られないようにしてください。", "パスワードなし"],
];

describe("pages the owner wants open, in any language", () => {
  it.each(LANGUAGES)("%s: opens them when both answers say so", async (_language, sentence, quote) => {
    const model = scripted(plan(quote), { open_to_anyone: "yes" }, plan(quote));
    const made = await run(project(), model.gateway, `${BAKERY_WORDS}\n${sentence}`);
    expect(model.secondQuestions().map((text) => sentOf(text).sentence)).toEqual([sentence]);
    expect(ownerSignsIn(made)).toBe(false);
    expect(notes(made)).toContain(`because you said: "${quote}"`);
  });

  it.each(LANGUAGES)("%s: keeps the password for the look-alike, and quotes it so that the owner can answer", async (_language, _open, _quote, sentence, quote) => {
    // The first answer reads it wrongly as "open"; the second one disagrees.
    const model = scripted(plan(quote), { open_to_anyone: "no" }, plan(quote));
    const made = await run(project(), model.gateway, `${BAKERY_WORDS}\n${sentence}`);
    expect(model.secondQuestions().map((text) => sentOf(text).sentence)).toEqual([sentence]);
    expect(ownerSignsIn(made)).toBe(true);
    expect(notes(made)).toContain(`although you wrote "${sentence}" Say that anyone may open the pages of the owner without a password`);
  });

  it("does not take an unclear answer as a yes, and does not ask about the same words again", async () => {
    const stateDb = project();
    const words = `${BAKERY_WORDS}\nパスワードは、まあ、どうかな。`;
    const model = scripted(plan("パスワード"), { open_to_anyone: "unclear" }, plan("パスワード"), plan("パスワード"), plan("パスワード"));
    const made = await run(stateDb, model.gateway, words);
    expect(ownerSignsIn(made)).toBe(true);
    await run(stateDb, model.gateway, words, { exclusions: ["no_payments", "no_messaging"] });
    expect(model.secondQuestions()).toHaveLength(1);
  });

  it("asks nothing and keeps the password for a quote that is not in the owner's words", async () => {
    const model = scripted(plan("कोई पासवर्ड नहीं चाहिए"), plan("कोई पासवर्ड नहीं चाहिए"));
    const made = await run(project(), model.gateway, `${BAKERY_WORDS}\nपासवर्ड ज़रूर होना चाहिए।`);
    expect(model.secondQuestions()).toEqual([]);
    expect(ownerSignsIn(made)).toBe(true);
    expect(notes(made)).not.toContain("although you wrote");
  });

  it("costs no second call when the model names no open pages", async () => {
    const model = scripted(bakeryPlan());
    await run(project(), model.gateway, `${BAKERY_WORDS}\nपासवर्ड के बारे में कुछ नहीं कहा।`);
    expect(model.asked).toHaveLength(1);
  });

  it("finds a quote typed with composed or separate accents and other quotation marks", async () => {
    const sentence = "Pas de « mot de passe » réservé, s'il vous plaît.";
    const quote = "mot de passe réservé".normalize("NFD");
    const model = scripted(plan(quote), { open_to_anyone: "yes" }, plan(quote));
    const made = await run(project(), model.gateway, `${BAKERY_WORDS}\n${sentence.normalize("NFC")}`);
    expect(ownerSignsIn(made)).toBe(false);
  });

  it("shows the second question what was written after the first place of the quote, not only after the last", async () => {
    const takeBack = "Actually, no password is a bad idea, please protect my pages.";
    const model = scripted(plan("no password"), { open_to_anyone: "no" }, plan("no password"));
    await run(project(), model.gateway, `${BAKERY_WORDS}\nI want no password.\n${takeBack}`);
    expect(sentOf(model.secondQuestions()[0]!).written_later).toContain(takeBack);
  });

  it("counts a later sentence that answers the note, even when the model keeps the earlier quote", async () => {
    const stateDb = project();
    const first = "बिना पासवर्ड के अच्छा रहेगा, शायद।";
    const answer = "हाँ, कोई भी बिना पासवर्ड के मेरे पन्ने खोल सकता है।";
    const model = scripted(plan("बिना पासवर्ड के अच्छा रहेगा"), { open_to_anyone: "unclear" }, plan("बिना पासवर्ड के अच्छा रहेगा"), plan("बिना पासवर्ड के अच्छा रहेगा"), { open_to_anyone: "yes" }, plan("बिना पासवर्ड के अच्छा रहेगा"));
    expect(ownerSignsIn(await run(stateDb, model.gateway, `${BAKERY_WORDS}\n${first}`))).toBe(true);
    const made = await run(stateDb, model.gateway, `${BAKERY_WORDS}\n${first}\n${answer}`, { changes: [{ id: "c1", text: answer }] });
    expect(sentOf(model.secondQuestions()[1]!)).toMatchObject({ sentence: first, written_later: expect.arrayContaining([answer]) });
    expect(ownerSignsIn(made)).toBe(false);
  });
});

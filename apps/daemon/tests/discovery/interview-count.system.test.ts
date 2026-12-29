// covers: AREA-DISCOVERY — eight openings: at most six questions in three rounds, and payment points only for paying in the app
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inProcessDaemon } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";

const OPENINGS: Record<string, string> = {
  todo: "A to-do list where I write down what I have to do, tick things off and see what is left.",
  bakery: "An app for my shop. It is a bakery. People see our breads and cakes with prices and can order something to pick up. I see the orders and mark them ready.",
  salon: "An app for my hair salon. Clients book an appointment with one of our stylists and see the free times. I see the bookings of the day on the computer in the salon.",
  club: "An app for our sports club. Trainers put in the training times, members see them and say whether they are coming.",
  stock: "A stock list for my small shop. I write down what we have, count it, and see what is running low.",
  gallery: "A photo gallery for my family. We put our holiday photos in albums and look at them together.",
  courses: "An app that sells my online courses. People look at the courses, pay in the app, and then watch the lessons.",
  lunch: "People order their lunch here every day and everyone can see all the orders of the day.",
  family: "The people in my family add things to buy, and everyone sees the whole list on their phone.",
  cakes: "A shop where people order cakes without an account and the owner has a list of the orders.",
  open: "People order their lunch in this app, one dish each, and the dishes are written on a list.",
  german: "Eine App für meinen Laden. Es ist eine Bäckerei. Die Leute sehen unser Brot und unsere Kuchen mit Preisen und können etwas zum Abholen bestellen. Ich sehe die Bestellungen und markiere sie als fertig.",
};
const ENGLISH: Record<string, string> = { german: OPENINGS.bakery! };
// The worst a model can do: it guesses every topic for every app.
const GUESSES = ["web", "auth", "payments", "api", "privacy", "notifications", "ai-llm", "cli", "browser-extension", "desktop", "mobile"];

function data(prompt: string, source: string): string {
  const m = new RegExp(`<data source="${source}">\\r?\\n([\\s\\S]*?)\\r?\\n</data>`).exec(prompt);
  return (m?.[1] ?? "").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function reply(name: string, prompt: string): string {
  const text = OPENINGS[name]!;
  const quote = { turn: "turn-0001", start: 0, end: text.length, quote: text };
  if (prompt.includes("prompt_id: opening-review@1")) {
    // A claim on a sentence with "without" in it has to keep that word, so the whole description is its value.
    const claim = (criterion: string, value: string) => ({ criterion, kind: "value", value: name === "cakes" ? text : value, evidence: [quote] });
    return JSON.stringify({
      rubrics: [
        { rubric: "opening.1", covered: ["purpose"], claims: [claim("product.purpose", "What the description says")], smallest_gap: null },
        { rubric: "opening.2", covered: ["audience"], claims: [claim("product.audience", "The people the description names")], smallest_gap: null },
        { rubric: "opening.4", covered: ["acceptance_example"], claims: [claim("workflows.primary", "What the description says")], smallest_gap: null },
      ],
      follow_up: null,
      domains: GUESSES.map((pack) => ({ pack, evidence: [quote], certain: false })),
    });
  }
  if (prompt.includes("prompt_id: batch-resolve@1")) {
    const criteria = JSON.parse(data(prompt, "criteria")) as { id: string; questionId: string }[];
    return JSON.stringify({ proposals: criteria.map((c) => ({ criterion: c.id, question: c.questionId, status: "missing", basis: null, value: null, evidence: [], rule: null, premises: [], delegation: null, conflict: null, missing_detail: c.id })), proposed_gaps: [] });
  }
  if (!prompt.includes("prompt_id:") && name === "german") return JSON.stringify({ english: ENGLISH[name] ?? text });
  return "{}";
}

interface Q { questionId: string; criterionId: string; text: string; optionsVersion: number; options: { id: string; label: string; recommended: boolean }[] }
interface D { currentCard: { questions: Q[] } | null; readiness: { canStart: { ready: boolean } }; chosenForYou: { criterionId: string; value: string }[] }

const EXPECTED: Record<string, readonly string[]> = {
  todo: [],
  bakery: ["money.how_paid"],
  salon: ["auth.needed", "time.opening_hours"],
  club: ["auth.needed", "actors.roles"],
  stock: [],
  gallery: [],
  courses: ["auth.needed", "billing.activation", "billing.refunds", "billing.tax_receipts"],
  german: ["money.how_paid"],
  lunch: ["money.how_paid"],
  family: [],
  cakes: ["money.how_paid"],
  open: ["money.how_paid", "actors.roles"],
};

/** What "Chosen for you" says about who sees what and about signing in. */
const CHOSEN: Record<string, { readonly roles?: string; readonly auth?: string }> = {
  bakery: { roles: "No, some things are only for me", auth: "Only you sign in" },
  german: { roles: "No, some things are only for me", auth: "Only you sign in" },
  cakes: { roles: "No, some things are only for me", auth: "Only you sign in" },
  lunch: { roles: "Yes, the same for all", auth: "No sign-in" },
  family: { roles: "Yes, the same for all", auth: "No sign-in" },
  todo: { auth: "No sign-in" },
};

/** Sends one opening and takes the recommended answer to every card, or `pick` where a card offers it. */
async function interview(name: string, pick = "") {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-count-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "ef-count-ws-"));
  const adapter = { complete: async (r: { prompt: string }) => ({ text: reply(name, `${(r as { systemPrompt?: string }).systemPrompt ?? ""}\n${r.prompt}`) }) };
  const daemon = await inProcessDaemon({
    profileDir: profile,
    modelGateway: createModelGateway({ providerOverride: { provider: "openai", apiKey: "sk-test" }, overrideAdapters: { discoveryPrimary: adapter, discoveryStrongerReviewer: adapter } }),
    probeOnStartup: false, simTask: false, simStepMs: 0, handshakeMs: 500, diffNote: "x",
  });
  await daemon.hello();
  await daemon.call("project.create", { workspaceDir: ws, title: "M" });
  let end = ((await daemon.call("chat.send", { text: OPENINGS[name], target: null, clauses: [] })) as { discovery: D }).discovery;
  const asked: string[] = [];
  const cards: string[][] = [];
  const seen = new Set<string>();
  while (!end.readiness.canStart.ready && asked.length < 30 && end.currentCard) {
    const ids = end.currentCard.questions.map((q) => q.criterionId);
    if (ids.some((id) => !seen.has(id))) { cards.push(ids.filter((id) => !seen.has(id))); ids.forEach((id) => seen.add(id)); }
    const q = end.currentCard.questions[0]!;
    asked.push(q.criterionId);
    const o = q.options.find((i) => i.id === pick) ?? q.options.find((i) => i.recommended) ?? q.options[0]!;
    end = ((await daemon.call("discovery.answer", { questionId: q.questionId, optionsVersion: q.optionsVersion, selectedOptionIds: [o.id] })) as { discovery: D }).discovery;
  }
  await daemon.close();
  for (const dir of [profile, ws]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A file Windows still holds is left in the temp folder.
    }
  }
  return { asked, cards, ready: end.readiness.canStart.ready, chosen: end.chosenForYou };
}

describe("how many questions an app gets", () => {
  it.each(Object.keys(OPENINGS))("%s", async (name) => {
    const { asked, cards, ready, chosen } = await interview(name);
    const value = (criterion: string) => chosen.find((item) => item.criterionId === criterion)?.value;
    const want = CHOSEN[name] ?? {};
    if (want.roles) expect(value("actors.roles"), "who sees what").toContain(want.roles);
    if (want.auth) expect(value("auth.needed"), "signing in").toContain(want.auth);
    expect(ready).toBe(true);
    expect([...asked].sort()).toEqual([...EXPECTED[name]!].sort());
    expect(asked.length).toBeLessThanOrEqual(6);
    expect(cards.length).toBeLessThanOrEqual(3);
  });

  it("opens the points about paying once the bakery says people pay online", async () => {
    const { asked, ready } = await interview("bakery", "online");
    expect(ready).toBe(true);
    expect(asked[0]).toBe("money.how_paid");
    expect(asked).toEqual(expect.arrayContaining(["billing.activation", "billing.refunds"]));
    expect(asked).not.toContain("billing.fulfillment_authority");
    expect(asked.length).toBeLessThanOrEqual(6);
  });
});

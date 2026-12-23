export const PROJECT_LOCAL_CRITIC_PROMPT_ID = "project-local-critic@1" as const;

export interface ProjectLocalCriticOption {
  readonly id: string;
  readonly label: string;
  readonly consequence: string;
  readonly recommended: boolean;
}

export interface ProjectLocalCriticQuestion {
  readonly criterion_id: string;
  readonly question_id: string;
  readonly title: string;
  readonly question: string;
  readonly why_it_matters: string;
  readonly risk_tier: "critical" | "high" | "medium";
  readonly options: readonly ProjectLocalCriticOption[];
}

export interface ProjectLocalCriticOutput {
  readonly questions: readonly ProjectLocalCriticQuestion[];
}

const BANNED_GENERIC_PATTERNS: readonly RegExp[] = [
  /which database/i,
  /use recommended setup/i,
  /specify custom behavior/i,
  /create,\s*view,\s*(?:and\s*)?update items/i,
  /local browser|desktop browser|responsive layout/i,
  /prototype.*mvp.*production/i,
  /which framework|frontend stack/i,
];

export const PROJECT_LOCAL_CRITIC_INSTRUCTION = [
  "You are an elite Staff Product Architect & Senior Engineer auditing a software spec BEFORE engineering starts.",
  "Your job is to catch non-obvious product mechanics, business-model ambiguities, core workflow edge cases, and product-coupled technical decisions that the developer has NOT settled yet and that an AI CANNOT safely guess.",
  "",
  "VAGUE FOCAL-FEATURE ZOOM-IN & DUAL-LENS AUDIT:",
  "- First identify the 2-3 core features the developer emphasized most heavily that leave concrete mechanics or boundaries unstated.",
  "- Zoom in on those focal vague features FIRST. Ask only what would change what gets built, each question on its own point. A small, ordinary app (a to-do list, a notes page) needs none to two; only a large or unusual product needs six to eight. Never ask to fill a number.",
  "- Lens A — Product & Business-Model: Supply/creator actors (admin-curated vs two-sided marketplace/sellers vs external feeds), core loop boundary/edge cases (e.g. over-budget action, pass/undo, empty-state fallback), filtering/matching semantics, catalog/variants, checkout/shipping/order lifecycle.",
  "- Lens B — Product-Coupled Technical: Technical boundaries that directly change product UX, trust, or security (server-enforced price secrecy vs UI-only hiding, real payment gateway + idempotent webhooks vs simulated checkout, media/photo storage limits, guest browsing vs gated auth, gesture/interaction splits).",
  "- STRICTLY BANNED: generic database/infra boilerplate (integer cents vs decimal, soft vs hard delete, relational DB choice, B2B workspace/tenant isolation on a B2C app, responsive layout, 'should there be authentication?').",
  "- Each question MUST have a DIFFERENT unique `criterion_id` (`project.<unique_topic_slug>`), never reuse the same `criterion_id` twice.",
  "- The product-brief block is the product. Do not invent a different product, and do not ask about anything already settled or explicitly excluded by negative constraints.",
  "- Each question MUST offer 2-4 concrete, mutually exclusive choices with explicit consequences.",
  "- Write each title, question, why_it_matters, label and consequence in the language of the product brief. Ids and JSON keys stay as they are.",
  "- Write each title, question, why_it_matters, label and consequence in the language of the product brief. Ids and JSON keys stay as they are.",
  "",
  "Return strictly ONE valid JSON object matching this closed schema (no markdown fences, no extra keys):",
  "{",
  '  "questions": [',
  "    {",
  '      "criterion_id": "project.<unique_topic_slug> (e.g. project.product_supply_model, project.over_budget_swipe_rule)",',
  '      "question_id": "Q-PROJ-<UNIQUE_SHORT_ID>",',
  '      "title": "Short label <= 60 chars",',
  '      "question": "Clear domain-specific question for the developer?",',
  '      "why_it_matters": "Concrete downstream impact on schema, state machine, safety, or UX.",',
  '      "risk_tier": "critical | high | medium",',
  '      "options": [',
  '        { "id": "opt_snake_id", "label": "Concrete choice label", "consequence": "Downstream consequence", "recommended": true },',
  '        { "id": "opt_other", "label": "Alternative choice label", "consequence": "Downstream consequence", "recommended": false }',
  "      ]",
  "    }",
  "  ]",
  "}",
].join("\n");

export function buildProjectLocalCriticPrompt(input: {
  readonly transcript: string;
  readonly settledDecisions: readonly { readonly criterionId: string; readonly value: string }[];
  readonly activeCriteria: readonly string[];
  readonly negativeConstraints: readonly string[];
}): string {
  return [
    "<instruction>",
    PROJECT_LOCAL_CRITIC_INSTRUCTION,
    "</instruction>",
    "<data source=\"product-brief\">",
    input.transcript.trim().length > 0 ? input.transcript : "(no product brief was supplied)",
    "</data>",
    "<data source=\"settled-decisions\">",
    JSON.stringify(input.settledDecisions),
    "</data>",
    "<data source=\"already-tracked-criteria\">",
    JSON.stringify(input.activeCriteria),
    "</data>",
    "<data source=\"negative-constraints\">",
    JSON.stringify(input.negativeConstraints),
    "</data>",
    "<user>",
    input.transcript,
    "</user>",
  ].join("\n");
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asNonEmptyStr(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function isGenericBoilerplateQuestion(q: ProjectLocalCriticQuestion): boolean {
  const combined = `${q.title} ${q.question} ${q.options.map((o) => o.label).join(" ")}`;
  return BANNED_GENERIC_PATTERNS.some((pattern) => pattern.test(combined));
}

function deriveUniqueCriterionId(
  rawCriterion: string,
  title: string,
  rawQid: string,
  seenCriteria: ReadonlySet<string>,
): string | null {
  const baseSlug = rawCriterion
    .replace(/^project\./i, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  if (baseSlug.length === 0) return null;
  const direct = `project.${baseSlug}`;
  if (!seenCriteria.has(direct)) return direct;

  const titleSlug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  if (titleSlug.length > 0) {
    const combined = `project.${baseSlug.slice(0, 14)}_${titleSlug}`.slice(0, 56);
    if (!seenCriteria.has(combined)) return combined;
    const topicOnly = `project.${titleSlug}`;
    if (!seenCriteria.has(topicOnly)) return topicOnly;
  }

  const qSlug = rawQid
    .replace(/^Q-PROJ-/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  if (qSlug.length > 0) {
    const withQ = `project.${baseSlug.slice(0, 20)}_${qSlug}`.slice(0, 56);
    if (!seenCriteria.has(withQ)) return withQ;
  }

  for (let i = 2; i <= 20; i += 1) {
    const numbered = `project.${baseSlug.slice(0, 44)}_${String(i)}`;
    if (!seenCriteria.has(numbered)) return numbered;
  }
  return null;
}

export function parseProjectLocalCriticOutput(
  raw: unknown,
  existingCriteria: ReadonlySet<string>,
  negativeConstraints: readonly string[] = [],
  onDrop?: (info: { readonly criterion?: string; readonly questionId?: string; readonly reason: string }) => void,
): ProjectLocalCriticOutput {
  const root = asObj(raw);
  if (!root || !Array.isArray(root.questions)) {
    return { questions: [] };
  }
  const denyPayments = negativeConstraints.some((c) => /no_payment|no_paid|free|local_only/i.test(c));
  const seenCriteria = new Set<string>(existingCriteria);
  const questions: ProjectLocalCriticQuestion[] = [];

  for (const entry of root.questions) {
    const obj = asObj(entry);
    if (!obj) {
      onDrop?.({ reason: "malformed_entry" });
      continue;
    }
    const rawCriterion = asNonEmptyStr(obj.criterion_id);
    const rawQid = asNonEmptyStr(obj.question_id);
    const title = asNonEmptyStr(obj.title);
    const question = asNonEmptyStr(obj.question);
    const why = asNonEmptyStr(obj.why_it_matters);
    if (!rawCriterion || !rawQid || !title || !question || !why) {
      onDrop?.({ ...(rawCriterion ? { criterion: rawCriterion } : {}), ...(rawQid ? { questionId: rawQid } : {}), reason: "missing_required_fields" });
      continue;
    }

    const normalizedRaw = rawCriterion.toLowerCase();
    if (existingCriteria.has(rawCriterion) || existingCriteria.has(normalizedRaw)) {
      onDrop?.({ criterion: rawCriterion, questionId: rawQid, reason: "already_tracked_criterion" });
      continue;
    }
    const baseDirect = `project.${rawCriterion
      .replace(/^project\./i, "")
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48)}`;
    if (existingCriteria.has(baseDirect)) {
      onDrop?.({ criterion: rawCriterion, questionId: rawQid, reason: "already_tracked_project_criterion" });
      continue;
    }

    const criterionId = deriveUniqueCriterionId(rawCriterion, title, rawQid, seenCriteria);
    if (!criterionId) {
      onDrop?.({ criterion: rawCriterion, questionId: rawQid, reason: "unable_to_derive_unique_criterion" });
      continue;
    }
    if (denyPayments && /\b(payment|billing|subscription|stripe|checkout|monetiz)\b/i.test(`${criterionId} ${title} ${question}`)) {
      onDrop?.({ criterion: criterionId, questionId: rawQid, reason: "excluded_by_negative_constraint" });
      continue;
    }

    const riskRaw = asNonEmptyStr(obj.risk_tier);
    const riskTier: "critical" | "high" | "medium" =
      riskRaw === "critical" || riskRaw === "high" || riskRaw === "medium" ? riskRaw : "high";

    if (!Array.isArray(obj.options) || obj.options.length < 2) {
      onDrop?.({ criterion: criterionId, questionId: rawQid, reason: "insufficient_options" });
      continue;
    }
    const options: ProjectLocalCriticOption[] = [];
    const seenOptIds = new Set<string>();
    for (const rawOpt of obj.options.slice(0, 4)) {
      const optObj = asObj(rawOpt);
      if (!optObj) continue;
      const optId = asNonEmptyStr(optObj.id)?.replace(/\s+/g, "_").toLowerCase();
      const label = asNonEmptyStr(optObj.label);
      const consequence = asNonEmptyStr(optObj.consequence) ?? "";
      if (!optId || !label || seenOptIds.has(optId)) continue;
      seenOptIds.add(optId);
      options.push({
        id: optId,
        label,
        consequence,
        recommended: optObj.recommended === true,
      });
    }
    if (options.length < 2) {
      onDrop?.({ criterion: criterionId, questionId: rawQid, reason: "invalid_options" });
      continue;
    }
    if (!options.some((opt) => opt.recommended)) {
      options[0] = { ...options[0]!, recommended: true };
    }

    const qId = rawQid.replace(/\s+/g, "-").toUpperCase();
    const item: ProjectLocalCriticQuestion = {
      criterion_id: criterionId,
      question_id: qId.startsWith("Q-PROJ-") ? qId : `Q-PROJ-${qId}`,
      title: title.slice(0, 80),
      question,
      why_it_matters: why,
      risk_tier: riskTier,
      options,
    };
    if (isGenericBoilerplateQuestion(item)) {
      onDrop?.({ criterion: criterionId, questionId: qId, reason: "banned_generic_boilerplate" });
      continue;
    }
    seenCriteria.add(criterionId);
    questions.push(item);
    if (questions.length >= 8) break;
  }

  return { questions };
}

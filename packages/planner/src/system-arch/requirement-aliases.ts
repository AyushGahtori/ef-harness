/**
 * Short requirement names the model can copy (N3). The model sees R1, R2, ...; the store, the checks and
 * the saved draft keep the real ids. A requirement the model left out is placed by EF, and it says so.
 */
import type { FeatureSpec, SettledRequirement, SynthesisInput } from "./types.js";

/** Ids up to this length are short enough to copy, so they are sent as they are. */
const SHORT_ENOUGH = 12;

export interface RequirementAliases {
  readonly input: SynthesisInput;
  /** A name the model wrote, to the real id; undefined when no requirement has that name. */
  toReal(name: string): string | undefined;
  /** A real id, to the name the model knows. */
  toShort(id: string): string;
  /** Rewrites every real id inside a text to its short name. */
  shortenText(text: string): string;
}

export function requirementAliases(input: SynthesisInput): RequirementAliases {
  const needed = input.requirements.some((item) => item.id.length > SHORT_ENOUGH);
  const short = new Map<string, string>();
  const real = new Map<string, string>();
  input.requirements.forEach((item, index) => {
    const name = needed ? `R${String(index + 1)}` : item.id;
    short.set(item.id, name);
    real.set(name, item.id);
  });
  const longestFirst = [...short.keys()].sort((a, b) => b.length - a.length);
  return {
    input: needed
      ? { ...input, requirements: input.requirements.map((item) => ({ ...item, id: short.get(item.id) ?? item.id })) }
      : input,
    toReal: (name) => real.get(name) ?? (short.has(name) ? name : undefined),
    toShort: (id) => short.get(id) ?? id,
    shortenText: (text) =>
      needed ? longestFirst.reduce((out, id) => out.split(id).join(short.get(id) ?? id), text) : text,
  };
}

/**
 * Rewrites the requirement names in a draft's feature map; a name renamed to undefined is removed. A draft
 * that is not JSON is returned as it is.
 */
export function mapDraftRequirements(draft: string, rename: (name: string) => string | undefined): string {
  let value: unknown;
  try {
    value = JSON.parse(draft) as unknown;
  } catch {
    return draft;
  }
  const features = (value as { feature_map?: unknown } | null)?.feature_map;
  if (!Array.isArray(features)) return draft;
  let changed = false;
  for (const feature of features as { requirements?: unknown }[]) {
    if (!Array.isArray(feature?.requirements)) continue;
    feature.requirements = (feature.requirements as unknown[]).flatMap((item) => {
      if (typeof item !== "string") return [item];
      const next = rename(item);
      if (next !== item) changed = true;
      return next === undefined ? [] : [next];
    });
  }
  return changed ? JSON.stringify(value) : draft;
}

export interface PlacedRequirement {
  readonly requirement: string;
  readonly feature: string;
}

/** The request for one small call that puts left-over requirements into features. */
export function buildPlacementInstruction(
  unplaced: readonly SettledRequirement[],
  features: readonly FeatureSpec[],
  toShort: (id: string) => string,
): string {
  return [
    "placement",
    `Here are ${String(unplaced.length)} requirements and ${String(features.length)} features. Put each requirement in exactly one feature.`,
    "requirements:",
    ...unplaced.map((item) => `- ${toShort(item.id)}: ${item.title} — ${item.text}`.replace(/\s+/g, " ")),
    "features:",
    ...features.map((item) => `- ${item.id}: ${item.title}`),
    'Reply with ONLY one JSON object { "placements": { "<requirement name>": "<feature id>" } } using only the names above.',
  ].join("\n");
}

function readPlacements(raw: string): Record<string, unknown> {
  try {
    const start = raw.indexOf("{");
    const value = JSON.parse(raw.slice(start, raw.lastIndexOf("}") + 1)) as { placements?: unknown };
    const placements = value.placements ?? value;
    return typeof placements === "object" && placements !== null ? (placements as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

function closest(requirement: SettledRequirement, features: readonly FeatureSpec[]): string {
  const wanted = words(`${requirement.id} ${requirement.title} ${requirement.text}`);
  let best = features[0]!;
  let bestScore = -1;
  for (const feature of features) {
    const score = [...words(`${feature.id} ${feature.title} ${feature.owns.join(" ")}`)].filter((word) => wanted.has(word)).length;
    if (score > bestScore) {
      best = feature;
      bestScore = score;
    }
  }
  return best.id;
}

/** Uses the model's answer where it names a real requirement and feature, and shared words for the rest. */
export function placeRequirements(
  reply: string,
  unplaced: readonly SettledRequirement[],
  features: readonly FeatureSpec[],
  toShort: (id: string) => string,
): PlacedRequirement[] {
  const answers = readPlacements(reply);
  const known = new Set(features.map((item) => item.id));
  return unplaced.map((requirement) => {
    const answer = answers[toShort(requirement.id)] ?? answers[requirement.id];
    const feature = typeof answer === "string" && known.has(answer) ? answer : closest(requirement, features);
    return { requirement: requirement.id, feature };
  });
}

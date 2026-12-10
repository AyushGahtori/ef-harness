import type { NarrativeSectionDoc } from "../../system-arch/narrative-writer.js";
import type { AssembledPlan } from "./assemble.js";
import { proseText } from "./prose-text.js";

export function topicDocPath(section: Pick<NarrativeSectionDoc, "slug">): string {
  return `docs/${section.slug}.md`;
}

/** Ids a flow already names: its own id, and the contracts and entities its steps touch. */
function flowCoverIds(plan: AssembledPlan): Set<string> {
  const ids = new Set<string>();
  for (const flow of plan.flows) {
    ids.add(flow.id);
    for (const step of flow.steps) {
      if (step.contract !== undefined) ids.add(step.contract);
      if (step.entity !== undefined) ids.add(step.entity);
    }
  }
  return ids;
}

/**
 * A payments section repeats a flow when every id it cites is a flow id or a contract or entity a flow
 * step already names. Such a section says nothing the journeys do not, so it gets no topic file.
 */
export function repeatsAFlow(section: NarrativeSectionDoc, plan: AssembledPlan): boolean {
  if (section.kind !== "payments") return false;
  const cover = flowCoverIds(plan);
  const cites = section.paragraphs.flatMap((paragraph) => paragraph.cites);
  return cites.length > 0 && cites.every((id) => cover.has(id));
}

/** The narrative sections that get a topic file: all of them, except a payments section that repeats a flow. */
export function topicSections(plan: AssembledPlan): NarrativeSectionDoc[] {
  return plan.narrative.filter((section) => !repeatsAFlow(section, plan));
}

/** The api and data sections are written by the reference renderer (`docs/api.md`, `docs/data-model.md`), which keeps their narrative. */
export const REFERENCE_KINDS: ReadonlySet<NarrativeSectionDoc["kind"]> = new Set<NarrativeSectionDoc["kind"]>(["api", "data"]);

/** A section's paragraphs, each followed by the ids it cites. */
export function narrativeLines(section: NarrativeSectionDoc): string[] {
  // Prose carries no ids (scorecard check 10); the cited ids are listed in code spans on the Sources line.
  return section.paragraphs.flatMap((paragraph) => [proseText(paragraph.text), "", `Sources: ${paragraph.cites.map((id) => `\`${id}\``).join(", ")}`, ""]);
}

/** `docs/*.md`, one file per topic section, each linked from ARCHITECTURE.md. */
export function renderTopicDocs(plan: AssembledPlan): { readonly path: string; readonly body: string }[] {
  return topicSections(plan)
    .filter((section) => !REFERENCE_KINDS.has(section.kind))
    .map((section) => ({
      path: topicDocPath(section),
      body: ["# " + section.title, "", "Part of [ARCHITECTURE.md](../ARCHITECTURE.md).", "", ...narrativeLines(section)].join("\n"),
    }));
}

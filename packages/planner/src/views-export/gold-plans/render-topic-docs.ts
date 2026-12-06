import type { NarrativeParagraph, NarrativeSectionDoc } from "../../system-arch/narrative-writer.js";
import type { AssembledPlan } from "./assemble.js";

export function topicDocPath(section: Pick<NarrativeSectionDoc, "slug">): string {
  return `docs/${section.slug}.md`;
}

function paragraphLine(paragraph: NarrativeParagraph): string {
  return `${paragraph.text} _[cites: ${paragraph.cites.join(", ")}]_`;
}

/** The numbered narrative inside ARCHITECTURE.md. Empty when the plan has no narrative. */
export function renderNarrativeSections(plan: AssembledPlan): string[] {
  if (plan.narrative.length === 0) return [];
  const lines = ["## Narrative", ""];
  for (const section of plan.narrative) {
    lines.push(`### ${String(section.order)}. ${section.title}`, "", ...section.paragraphs.flatMap((paragraph) => [paragraphLine(paragraph), ""]));
    lines.push(`Full topic file: [${topicDocPath(section)}](${topicDocPath(section)})`, "");
  }
  return lines;
}

/** `docs/*.md`, one file per narrative section, each linked from ARCHITECTURE.md. */
export function renderTopicDocs(plan: AssembledPlan): { readonly path: string; readonly body: string }[] {
  return plan.narrative.map((section) => ({
    path: topicDocPath(section),
    body: [
      `# ${section.title}`,
      "",
      "Part of [ARCHITECTURE.md](../ARCHITECTURE.md).",
      "",
      ...section.paragraphs.flatMap((paragraph) => [paragraph.text, "", `Sources: ${paragraph.cites.map((id) => `\`${id}\``).join(", ")}`, ""]),
    ].join("\n"),
  }));
}

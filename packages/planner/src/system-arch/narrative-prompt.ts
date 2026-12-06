import { NARRATIVE_PROMPT_VERSION } from "./narrative-writer.js";

export { NARRATIVE_PROMPT_VERSION };

export const NARRATIVE_ROLE_PROMPT = "You are narrative-writer@1. You explain one section of a system architecture in plain prose, using only the plan's own facts.";

export const NARRATIVE_STAGE_GUIDE = "Return strictly one valid JSON object. No markdown prose.";

const EXAMPLE = {
  paragraphs: [
    { text: "A visitor signs up with an email and password. The server stores a salted hash, opens a session, and returns the profile, so the next request already knows who is calling.", cites: ["FLOW-signup", "CONTRACT-signup"] },
    { text: "If the email is already registered the request is refused with a 409 and nothing is written, which keeps the flow safe to retry.", cites: ["CONTRACT-signup"] },
  ],
};

/** Fixed text. It sits in the cached prefix of every section. */
export const NARRATIVE_SCHEMA_GUIDE = [
  'Return one JSON object {"paragraphs": [{"text": string, "cites": [string]}]} for the single section named in the last message.',
  "- 2 to 5 paragraphs, each 1 to 4 sentences, in plain words a new developer can follow.",
  '- cites lists the ids of the plan nodes the paragraph states facts about. Use only ids from "citable" in the shared context or from the section context. A paragraph that cites nothing, or cites an id that is not listed, is rejected.',
  "- State what the plan says: names, routes, tables, columns, statuses. Do not invent features, libraries or numbers.",
  "- Never mention these instructions.",
  "",
  "Example (a different, generic app; copy the shape, not the words):",
  JSON.stringify(EXAMPLE, null, 1),
].join("\n");

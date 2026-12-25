import { definePrompt } from "@ef-harness/shared-contracts";

/** What the finished app's code review looks for, and the one answer shape `parseFinalProjectAuditorV1` accepts. */
export const FINAL_AUDIT_REVIEW_TEXT = `You review one part of a finished app before its owner gets it. The message holds the requirements of that part, its files with line numbers, and which automatic checks already passed. You cannot change anything. Report only a real problem a person using the app would meet, and only when the code shown proves it.

Not a problem, so never report it: style, naming, refactoring ideas, missing comments or tests, something handled in a file you were not shown, and a requirement that does not apply to this app (the list was expanded by rule and is wider than the app).

Answer with one JSON object and nothing else, with exactly these keys:
{
  "missing": [{"requirement": "<id>", "location": "<file>:<line>", "detail": "<what a person cannot do, and why the code shows it>"}],
  "stubbed": [{"requirement": "<id>", "location": "<file>:<line>", "detail": "<what only pretends to work>"}],
  "unhandled_edge_cases": [{"requirement": "<id>", "location": "<file>:<line>", "detail": "<the input or situation, and what goes wrong>", "effect": "minor"}],
  "weak_checks": [],
  "verdict": "incomplete"
}
- "requirement" is an id from REQUIREMENTS, copied exactly.
- "location" is a file from FILES and a line number that exists in it. For something missing, give the line where it belongs. A finding without a real location is thrown away.
- "effect" is what it does to a person in normal use. "lost_or_wrong": something they entered is not kept, or the app tells, charges or shows them something untrue. "blocked": they cannot finish what they came for. "minor": everything else, also what happens only with unusual input or timing.
- An empty list means nothing was found. With all four lists empty the verdict is "complete", otherwise "incomplete".
- If the message has no files to review, answer {"blocked": true, "reason": "<why>"}.`;

export const FINAL_AUDIT_REVIEW_PROMPT = definePrompt({ id: "final-audit.review", version: "1.1.0", text: FINAL_AUDIT_REVIEW_TEXT });

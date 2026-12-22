/**
 * M4: on a finished project, does this message clearly ask for a change? Only clear wording counts: a question or small
 * talk stays ordinary chat, and nothing is planned or written for it.
 */
const ASKS = /^(?:please\s+|also\s+|now\s+|and\s+|can you\s+|could you\s+|i want (?:you )?to\s+|i need (?:you )?to\s+|let's\s+)*(add|fix|change|make|remove|delete|rename|replace|update|implement|create|build|support|move|use)\b/i;
const BROKEN = /\b(doesn'?t work|does not work|isn'?t working|is not working|is broken|does nothing|stopped working|crashes)\b/i;
const QUESTION = /^(how|what|why|where|when|which|who|is|are|does|do|did|will|would|should|can i|could i)\b/i;

export function isChangeRequest(text: string): boolean {
  const message = text.trim();
  if (message.length === 0 || QUESTION.test(message)) return false;
  return ASKS.test(message) || (BROKEN.test(message) && !message.endsWith("?"));
}

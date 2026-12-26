/**
 * Values the owner never gave. What the owner says they set themselves is something version 1 lets them set, and an
 * assumption about a number, a time or a limit says which one.
 */
import { inVersionOne } from "./parse.js";
import type { ProductCapability, ProductPlan } from "./types.js";

const DOES = "(?:set|choose|enter|change|define|edit|adjust|update|decide|add|fill in|pick)";
/** "which I set myself", "we change them ourselves". "You decide the rest" is not the owner. */
const BY_THEMSELVES = new RegExp(`\\b(?:I|we)\\b[^.;!?]{0,30}?\\b${DOES}\\b[^.;!?]{0,40}?\\b(?:myself|ourselves)\\b|\\b(?:which|that) (?:I|we) (?:can )?${DOES}\\b`, "i");
const NOT_A_THING = new Set("also adjust change choose decide define edit enter every from have into just like mine myself only ourselves ours pick should that their them then there these they this those update want what when which will with would each".split(" "));
const SETS = /\b(?:sets?|setting|changes?|edits?|enters?|adds?|manages?|updates?|adjusts?|defines?)\b/i;
const HOURS = /\b(?:opening|open hours|hours)\b/i;
const PER_DAY = /\b(?:closed|weekdays?|day of the week|each day|every day|per day)\b/i;

const things = (sentence: string): string[] => sentence.toLowerCase().split(/[^\p{L}]+/u).filter((word) => word.length >= 4 && !NOT_A_THING.has(word)).map((word) => word.replace(/s$/, ""));

const said = (item: ProductCapability): string => [item.title, item.story, ...item.acceptance.flatMap((one) => [one.when, one.then])].join(". ");

/** One message per thing the owner says they set that no capability of version 1 lets them set. */
export function unsettable(plan: ProductPlan, ownerWords: string): string[] {
  const managers = plan.actors.filter((actor) => actor.signs_in || (plan.managed_by ?? []).some((name) => name.toLowerCase() === actor.name.toLowerCase())).map((actor) => actor.name.toLowerCase());
  const theirs = plan.capabilities.filter((item) => inVersionOne(item.priority) && (managers.length === 0 || managers.includes(item.actor.toLowerCase())) && SETS.test(`${item.title}. ${item.story}`));
  const sentences = ownerWords.split(/[.!?\n]+/).map((sentence) => sentence.trim());
  return sentences.flatMap((sentence, index) => {
    if (!BY_THEMSELVES.test(sentence)) return [];
    // "I set them myself" names the thing in the sentence before.
    const named = things(sentence).length > 0 ? sentence : `${sentences[index - 1] ?? ""} ${sentence}`;
    const words = things(named);
    const hours = HOURS.test(named);
    if (theirs.some((item) => (words.length === 0 || words.some((word) => said(item).toLowerCase().includes(word))) && (!hours || PER_DAY.test(said(item))))) return [];
    return [`capabilities: the owner wrote "${sentence.slice(0, 120)}", so version 1 lets them set it in the app. Add a capability of the one who manages the app that sets it${hours ? ", with opening hours for each weekday and a day that can be closed" : ""}.`];
  });
}

const NEEDS_A_VALUE = /(?:^opening (?:hours|times)\b|\b(?:the |our )opening (?:hours|times) (?:are|is|stay)|\b(?:open(?:s|ed)? (?:from|on|at|between)|limit(?:s|ed)?|maximum|minimum|at most|at least|up to|in advance|time slots?|stays? (?:open|signed in)|(?:short|long) (?:while|time|session)|after a while)\b)/i;
const A_VALUE = /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|sixty|ninety|half|no limit|not limited|any number)\b/i;

/** An assumption about a number, a time or a limit that names none. One about what the owner sets in the app may. */
export function unnamedValues(plan: ProductPlan): string[] {
  return plan.assumptions.flatMap((item, index) => {
    if (item.by_code || item.offers !== undefined || !NEEDS_A_VALUE.test(item.text) || A_VALUE.test(item.text)) return [];
    return [`assumptions[${String(index)}]: "${item.text.slice(0, 120)}" is about a number, a time or a limit and names none. Say the value, for example "open Monday to Saturday, 09:00 to 18:00, closed on Sunday".`];
  });
}

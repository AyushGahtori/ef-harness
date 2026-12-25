/**
 * "Mark ready" pressed twice must get one answer. The state machine calls it no move, a contract often answers 200 and
 * a task may say 409, so each part is built to another answer. The contract decides; task text is made to say the same.
 * Found only where a route is named after the move (`/orders/:id/ready`, `/cancel` for cancelled), and in text that
 * speaks of doing it again ("already", "again", "twice", "a second") beside a refusal or a success. No line is ever
 * deleted: only the wrong status in it is put right.
 */
export interface MoveContract {
  readonly id: string;
  readonly method?: string;
  readonly route: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string; readonly when: string }[];
}

export interface RepeatedMove {
  readonly contractId: string;
  readonly table: string;
  readonly noun: string;
  readonly state: string;
  /** The word of the route: "cancel" for cancelled. */
  readonly verb: string;
  /** What asking again answers. */
  readonly status: number;
  readonly errorCode?: string;
}

const singular = (table: string): string => table.replace(/ies$/, "y").replace(/s$/, "").replaceAll("_", " ");
const GENERAL_REFUSAL = /not allowed|invalid (?:move|transition)|wrong state|cannot move/i;

export function repeatedMoves(machines: readonly { readonly table: string; readonly states: readonly string[] }[], contracts: readonly MoveContract[]): RepeatedMove[] {
  return contracts.flatMap((contract) => {
    const found = /\/([a-z_-]+)\/[:{][^/]+\/([a-z-]{4,})\/?$/i.exec(contract.route);
    if (!found || !/^(?:POST|PUT|PATCH)$/i.test(contract.method ?? "POST")) return [];
    const [, table = "", word = ""] = found;
    for (const machine of machines) {
      if (machine.table.toLowerCase() !== table.toLowerCase().replaceAll("-", "_")) continue;
      const state = machine.states.find((one) => one.toLowerCase().startsWith(word.toLowerCase().replace(/e$/, "")));
      if (state === undefined) continue;
      const others = machine.states.filter((one) => one !== state);
      const refusal = contract.statuses?.find(
        (status) => status.code >= 400 && status.code < 500 && ((/already/i.test(status.when) && status.when.toLowerCase().includes(state)) || (GENERAL_REFUSAL.test(status.when) && !others.some((other) => status.when.toLowerCase().includes(other)))),
      );
      const success = contract.statuses?.find((status) => status.code < 300);
      if (!refusal && !success) return [];
      return [{ contractId: contract.id, table, noun: singular(machine.table), state, verb: word.toLowerCase().replace(/e$/, ""), status: refusal?.code ?? success!.code, ...(refusal?.errorCode ? { errorCode: refusal.errorCode } : {}) }];
    }
    return [];
  });
}

export const moveLine = (move: RepeatedMove): string =>
  move.status < 300
    ? `asking again to make a ${move.state} ${move.noun} ${move.state} is not a move: it answers ${String(move.status)} and changes nothing`
    : `asking again to make a ${move.state} ${move.noun} ${move.state} is refused with ${String(move.status)}${move.errorCode ? ` ${move.errorCode}` : ""}`;

const mentions = (move: RepeatedMove): RegExp => new RegExp(`\\b(?:${move.state.toLowerCase()}|${move.verb})`, "i");

const AGAIN = /\b(?:again|twice|a second|second time)\b/i;
/** Words that say how it is answered: a sentence of nothing but these and the thing names no other action. */
const ANSWER_WORDS = new Set(
  "a an the is are was be been when if then it that this its of for to on in at and or not no with same case cannot can answer answers answered return returns respond responds refuse refuses refused reject rejects rejected fail fails error code status http request response get gets mark marked marking set setting make made making move changes nothing stays succeeds accepted".split(" "),
);

/** "Cancelling an already cancelled booking", not "a booking already cancelled cannot be paid". */
function sameMove(sentence: string, move: RepeatedMove): boolean {
  const rest = sentence.replace(new RegExp(`\\balready (?:been )?(?:marked (?:as )?)?${move.state}\\b`, "gi"), " ");
  if (rest === sentence) return AGAIN.test(sentence) && mentions(move).test(sentence);
  const words = rest.replace(/\b[A-Z]+_[A-Z_]+\b/g, " ").toLowerCase().match(/\p{L}+/gu) ?? [];
  return mentions(move).test(rest) || words.every((word) => ANSWER_WORDS.has(word) || move.noun.toLowerCase().split(" ").includes(word));
}

/** Whether this sentence gives the other answer for the same move done again. */
function sentenceSaysOtherwise(sentence: string, move: RepeatedMove): boolean {
  if (!sameMove(sentence, move)) return false;
  return move.status < 300
    ? /\b(?:40\d|[A-Z]+_[A-Z_]+|[Rr]efus\w*|[Rr]eject\w*|fails?|error)\b|\bcannot be (?:marked|made|set)\b|\bnot allowed\b/.test(sentence)
    : /\b20\d\b|\bstays\b|\bsucceed\w*|\bchanges nothing\b|\baccepted\b/i.test(sentence) && !/\b40\d\b/.test(sentence);
}

/** Sentences and the gaps between them, in order. */
const sentences = (text: string): string[] => text.split(/(?<=[.;])(\s+)/);

/** One sentence or edge case that gives the other answer for the same move done again. */
export function saysOtherwise(text: string, move: RepeatedMove): boolean {
  return sentences(text).some((sentence) => sentenceSaysOtherwise(sentence, move));
}

/** A refusal that is not about the move made twice: never rewritten. */
const NOT_ABOUT_THE_MOVE = /\b40[134]\b/;

/** Whether the one status of this sentence can be replaced without touching what it says about something else. */
const exact = (sentence: string): boolean => (sentence.match(/\b[2-5]\d\d\b/g) ?? []).length <= 1 && !NOT_ABOUT_THE_MOVE.test(sentence);

/** The line with the contract's status in the sentence about the move; other sentences and statuses stay. */
function putRight(line: string, move: RepeatedMove): string {
  const wrong = move.status < 300 ? /\b4\d\d\b(?: [A-Z]+_[A-Z_]+)?/ : /\b2\d\d\b/;
  return sentences(line)
    .map((sentence) => (sentenceSaysOtherwise(sentence, move) && exact(sentence) ? sentence.replace(wrong, `${String(move.status)}${move.errorCode ? ` ${move.errorCode}` : ""}`) : sentence))
    .join("");
}

/** A line that gives another answer and could not be corrected exactly: the walk settles it. */
export interface UnsettledMove {
  readonly task: string;
  readonly line: string;
  readonly answer: string;
}

interface MoveTask {
  readonly id: string;
  readonly entityIds?: readonly string[];
  readonly contractIds?: readonly string[];
  readonly behaviors?: readonly string[];
}

/**
 * Puts the wrong status of a behaviour line right, and writes the one answer into every task that stores the thing or
 * answers for the move. A page only shows buttons, so it is left alone.
 */
export function settleRepeatedMoves<T extends MoveTask>(tasks: readonly T[], moves: readonly RepeatedMove[], entityOf: (table: string) => string | undefined): { readonly tasks: T[]; readonly changed: string[]; readonly left: UnsettledMove[] } {
  const changed: string[] = [];
  const left: UnsettledMove[] = [];
  const out = tasks.map((task) => {
    let lines = [...(task.behaviors ?? [])];
    for (const move of moves) {
      if (!(task.contractIds ?? []).includes(move.contractId)) continue;
      const wrong = lines.filter((line) => saysOtherwise(line, move));
      lines = lines.map((line) => putRight(line, move));
      for (const line of lines) if (line !== moveLine(move) && saysOtherwise(line, move)) left.push({ task: task.id, line, answer: moveLine(move) });
      const stores = (task.entityIds ?? []).includes(entityOf(move.table) ?? "");
      const serves = lines.some((line) => /\b[2-5]\d\d\b|refus|not allowed/i.test(line));
      if (wrong.length === 0 && !stores && !serves) continue;
      if (!lines.includes(moveLine(move))) lines.push(moveLine(move));
    }
    if (JSON.stringify(lines) === JSON.stringify(task.behaviors ?? [])) return task;
    changed.push(task.id);
    return { ...task, behaviors: lines };
  });
  return { tasks: out, changed, left };
}

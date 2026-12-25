/**
 * "Mark ready" pressed twice must get one answer. The state machine calls it no move, a contract often answers 200 and
 * a task may say 409, so each part is built to another answer. The contract decides; task text is made to say the same.
 * Found only where a route is named after the move (`/orders/:id/ready`, `/cancel` for cancelled), and in text that
 * says "already ready" or "a ready order" beside a refusal or a success. Other wordings pass unseen.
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
      return [{ contractId: contract.id, table, noun: singular(machine.table), state, status: refusal?.code ?? success!.code, ...(refusal?.errorCode ? { errorCode: refusal.errorCode } : {}) }];
    }
    return [];
  });
}

export const moveLine = (move: RepeatedMove): string =>
  move.status < 300
    ? `asking again to make a ${move.state} ${move.noun} ${move.state} is not a move: it answers ${String(move.status)} and changes nothing`
    : `asking again to make a ${move.state} ${move.noun} ${move.state} is refused with ${String(move.status)}${move.errorCode ? ` ${move.errorCode}` : ""}`;

/** One sentence or edge case that gives the other answer for a thing that already has the state. */
export function saysOtherwise(text: string, move: RepeatedMove): boolean {
  const state = move.state.toLowerCase();
  const again = new RegExp(`\\balready (?:been )?(?:marked (?:as )?)?${state}\\b|\\b(?:a|an|the) ${state} ${move.noun}\\b|\\b${state} (?:again|twice)\\b`, "i");
  return text.split(/(?<=[.;])\s+/).some((sentence) => {
    if (!again.test(sentence)) return false;
    return move.status < 300
      ? /\b(?:40\d|[A-Z]+_[A-Z_]+|refus\w*|reject\w*|fails?|error)\b|\bcannot be (?:marked|made|set)\b|\bnot allowed\b/i.test(sentence)
      : /\b20\d\b|\bstays\b|\bsucceed\w*|\bchanges nothing\b|\baccepted\b/i.test(sentence) && !/\b40\d\b/.test(sentence);
  });
}

interface MoveTask {
  readonly id: string;
  readonly entityIds?: readonly string[];
  readonly contractIds?: readonly string[];
  readonly behaviors?: readonly string[];
}

/**
 * Drops behaviour lines that give the other answer, and writes the one answer into every task that stores the thing or
 * answers for the move. A page only shows buttons, so it is left alone.
 */
export function settleRepeatedMoves<T extends MoveTask>(tasks: readonly T[], moves: readonly RepeatedMove[], entityOf: (table: string) => string | undefined): { readonly tasks: T[]; readonly changed: string[] } {
  const changed: string[] = [];
  const out = tasks.map((task) => {
    let lines = [...(task.behaviors ?? [])];
    for (const move of moves) {
      if (!(task.contractIds ?? []).includes(move.contractId)) continue;
      const wrong = lines.filter((line) => saysOtherwise(line, move));
      const stores = (task.entityIds ?? []).includes(entityOf(move.table) ?? "");
      const serves = lines.some((line) => /\b[2-5]\d\d\b|refus|not allowed/i.test(line));
      if (wrong.length === 0 && !stores && !serves) continue;
      lines = lines.filter((line) => !wrong.includes(line));
      if (!lines.includes(moveLine(move))) lines.push(moveLine(move));
    }
    if (JSON.stringify(lines) === JSON.stringify(task.behaviors ?? [])) return task;
    changed.push(task.id);
    return { ...task, behaviors: lines };
  });
  return { tasks: out, changed };
}

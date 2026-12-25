/**
 * A contract is the truth for task texts. Found only what can be compared exactly: the field names a text sends
 * in a request body, and the number a text gives to one of the contract's error codes. Nothing is changed here.
 */
export interface WordedContract {
  readonly id: string;
  readonly method?: string;
  readonly route: string;
  readonly requestType?: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string }[];
}

export interface ContractMisfit {
  readonly contractId: string;
  /** The words of the contract, to say to the author and to the worker. */
  readonly truth: string;
}

/** The field names of the object that opens at `text[open]`, nested objects left out; null when it never closes. */
function fieldsAt(text: string, open: number): string[] | null {
  let depth = 0;
  let top = "";
  for (let i = open; i < text.length; i += 1) {
    const char = text[i] ?? "";
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return top.split(/[,;]/).flatMap((part) => /^\s*["']?(\w+)["']?\??\s*(?::|$)/.exec(part)?.[1] ?? []);
    } else if (depth === 1) top += char;
  }
  return null;
}

/** The body a contract takes, for one that takes an object of named fields. */
function takes(contract: WordedContract): string[] | null {
  const type = contract.requestType?.trim() ?? "";
  if (!contract.method || /^get$/i.test(contract.method) || !type.startsWith("{")) return null;
  const fields = fieldsAt(type, 0);
  return fields === null || fields.length === 0 ? null : fields;
}

const takesLine = (contract: WordedContract, fields: readonly string[]): string => `${contract.method ?? ""} ${contract.route} takes { ${fields.join(", ")} }`;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `cited` are the contracts the task is given; `all` every contract, for a text that names a route outright. */
export function contractWords(texts: readonly string[], cited: readonly WordedContract[], all: readonly WordedContract[]): ContractMisfit[] {
  const found = new Map<string, ContractMisfit>();
  const add = (contractId: string, truth: string): void => void found.set(truth, { contractId, truth });
  const bodies = cited.flatMap((contract) => {
    const fields = takes(contract);
    return fields === null ? [] : [{ contract, fields }];
  });
  const named = all.flatMap((contract) => {
    const fields = takes(contract);
    return fields === null ? [] : [{ contract, fields, at: new RegExp(`\\b${escaped(contract.method ?? "")} ${escaped(contract.route)}(?![\\w/{-])[^.{]{0,40}\\bwith\\b[^.{]{0,20}(?=\\{)`, "g") }];
  });
  const unknown = (sent: readonly string[] | null, fields: readonly string[]): boolean => sent !== null && sent.some((field) => !fields.includes(field));
  for (const text of texts) {
    // A signature's "body: {...}": it must fit one of the bodies the task's contracts take.
    for (const match of text.matchAll(/\bbody\s*:\s*(?=\{)/g)) {
      const sent = fieldsAt(text, match.index + match[0].length);
      const first = bodies[0];
      if (first && bodies.every((body) => unknown(sent, body.fields))) add(first.contract.id, bodies.map((body) => takesLine(body.contract, body.fields)).join("; "));
    }
    for (const { contract, fields, at } of named) {
      for (const match of text.matchAll(at)) {
        if (unknown(fieldsAt(text, match.index + match[0].length), fields)) add(contract.id, takesLine(contract, fields));
      }
    }
    for (const match of text.matchAll(/\b([1-5]\d\d)\s+(?:with\s+)?`?([A-Z]+(?:_[A-Z]+)+)\b/g)) {
      const [, number = "", code = ""] = match;
      const same = cited.flatMap((contract) => (contract.statuses ?? []).filter((status) => status.errorCode === code).map((status) => ({ contract, status })));
      const first = same[0];
      if (first && !same.some((item) => item.status.code === Number(number))) add(first.contract.id, `${code} answers ${String(first.status.code)}`);
    }
  }
  return [...found.values()];
}

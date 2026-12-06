/** RFC 6902 JSON Patch (add, remove, replace, move, copy, test) with RFC 6901 pointers. */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type JsonPatchOp =
  | { readonly op: "add" | "replace" | "test"; readonly path: string; readonly value: unknown }
  | { readonly op: "remove"; readonly path: string }
  | { readonly op: "move" | "copy"; readonly from: string; readonly path: string };

export class JsonPatchError extends Error {
  readonly opIndex: number;
  readonly path: string;

  constructor(opIndex: number, path: string, message: string) {
    super(`patch op ${String(opIndex)} at ${path === "" ? "(root)" : path}: ${message}`);
    this.name = "JsonPatchError";
    this.opIndex = opIndex;
    this.path = path;
  }
}

export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new Error(`invalid JSON Pointer: ${pointer}`);
  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isContainer(a) || !isContainer(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => key in right && deepEqual(left[key], right[key]));
}

function arrayIndex(token: string, length: number, allowEnd: boolean, opIndex: number, path: string): number {
  if (token === "-") {
    if (!allowEnd) throw new JsonPatchError(opIndex, path, "'-' is only valid when adding");
    return length;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(token)) throw new JsonPatchError(opIndex, path, `invalid array index '${token}'`);
  const index = Number(token);
  if (index > length || (!allowEnd && index === length)) {
    throw new JsonPatchError(opIndex, path, `array index ${token} out of range`);
  }
  return index;
}

function resolveParent(
  doc: unknown,
  tokens: readonly string[],
  opIndex: number,
  path: string,
): Record<string, unknown> | unknown[] {
  let current: unknown = doc;
  for (const token of tokens.slice(0, -1)) {
    if (Array.isArray(current)) {
      current = current[arrayIndex(token, current.length, false, opIndex, path)];
    } else if (isContainer(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        throw new JsonPatchError(opIndex, path, `missing path segment '${token}'`);
      }
      current = (current as Record<string, unknown>)[token];
    } else {
      throw new JsonPatchError(opIndex, path, `cannot descend into a scalar at '${token}'`);
    }
  }
  if (!isContainer(current)) throw new JsonPatchError(opIndex, path, "parent is not an object or array");
  return current;
}

function getAt(doc: unknown, pointer: string, opIndex: number): unknown {
  const tokens = parsePointerAt(pointer, opIndex);
  if (tokens.length === 0) return doc;
  const parent = resolveParent(doc, tokens, opIndex, pointer);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) return parent[arrayIndex(last, parent.length, false, opIndex, pointer)];
  if (!Object.prototype.hasOwnProperty.call(parent, last)) {
    throw new JsonPatchError(opIndex, pointer, "path does not exist");
  }
  return (parent as Record<string, unknown>)[last];
}

function parsePointerAt(pointer: string, opIndex: number): string[] {
  try {
    return parsePointer(pointer);
  } catch (error) {
    throw new JsonPatchError(opIndex, pointer, error instanceof Error ? error.message : "invalid pointer");
  }
}

function addAt(doc: unknown, pointer: string, value: unknown, opIndex: number): unknown {
  const tokens = parsePointerAt(pointer, opIndex);
  if (tokens.length === 0) return clone(value);
  const parent = resolveParent(doc, tokens, opIndex, pointer);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) {
    parent.splice(arrayIndex(last, parent.length, true, opIndex, pointer), 0, clone(value));
  } else {
    (parent as Record<string, unknown>)[last] = clone(value);
  }
  return doc;
}

function removeAt(doc: unknown, pointer: string, opIndex: number): unknown {
  const tokens = parsePointerAt(pointer, opIndex);
  if (tokens.length === 0) throw new JsonPatchError(opIndex, pointer, "cannot remove the document root");
  const parent = resolveParent(doc, tokens, opIndex, pointer);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) {
    parent.splice(arrayIndex(last, parent.length, false, opIndex, pointer), 1);
  } else {
    if (!Object.prototype.hasOwnProperty.call(parent, last)) {
      throw new JsonPatchError(opIndex, pointer, "path does not exist");
    }
    delete (parent as Record<string, unknown>)[last];
  }
  return doc;
}

/** Applies the ops to a copy of `doc`. Never mutates the input; throws on the first failing op. */
export function applyJsonPatch<T = unknown>(doc: T, ops: readonly JsonPatchOp[]): T {
  let working: unknown = clone(doc);
  ops.forEach((operation, opIndex) => {
    const path = operation.path;
    switch (operation.op) {
      case "add":
        working = addAt(working, path, operation.value, opIndex);
        return;
      case "remove":
        working = removeAt(working, path, opIndex);
        return;
      case "replace": {
        getAt(working, path, opIndex);
        const tokens = parsePointerAt(path, opIndex);
        if (tokens.length === 0) {
          working = clone(operation.value);
          return;
        }
        const parent = resolveParent(working, tokens, opIndex, path);
        const last = tokens[tokens.length - 1]!;
        if (Array.isArray(parent)) parent[arrayIndex(last, parent.length, false, opIndex, path)] = clone(operation.value);
        else (parent as Record<string, unknown>)[last] = clone(operation.value);
        return;
      }
      case "copy":
        working = addAt(working, path, getAt(working, operation.from, opIndex), opIndex);
        return;
      case "move": {
        if (path === operation.from) return;
        if (path.startsWith(`${operation.from}/`)) {
          throw new JsonPatchError(opIndex, path, "cannot move a value into one of its own children");
        }
        const value = getAt(working, operation.from, opIndex);
        working = removeAt(working, operation.from, opIndex);
        working = addAt(working, path, value, opIndex);
        return;
      }
      case "test":
        if (!deepEqual(getAt(working, path, opIndex), operation.value)) {
          throw new JsonPatchError(opIndex, path, "test failed: value does not match");
        }
        return;
    }
  });
  return working as T;
}

const OPS = new Set(["add", "remove", "replace", "move", "copy", "test"]);

/** Accepts `{ patch: [...] }` or a bare array of ops. Anything else is rejected. */
export function parsePatchResponse(raw: unknown): JsonPatchOp[] {
  const list =
    Array.isArray(raw)
      ? raw
      : typeof raw === "object" && raw !== null && Array.isArray((raw as { patch?: unknown }).patch)
        ? (raw as { patch: unknown[] }).patch
        : null;
  if (list === null) throw new Error("patch response must be an array or { patch: [...] }");
  return list.map((item, index) => {
    if (typeof item !== "object" || item === null) throw new Error(`patch op ${String(index)} is not an object`);
    const record = item as Record<string, unknown>;
    if (typeof record.op !== "string" || !OPS.has(record.op)) throw new Error(`patch op ${String(index)} has an unknown op`);
    if (typeof record.path !== "string") throw new Error(`patch op ${String(index)} has no path`);
    if ((record.op === "move" || record.op === "copy") && typeof record.from !== "string") {
      throw new Error(`patch op ${String(index)} needs a from`);
    }
    if ((record.op === "add" || record.op === "replace" || record.op === "test") && !("value" in record)) {
      throw new Error(`patch op ${String(index)} needs a value`);
    }
    return record as unknown as JsonPatchOp;
  });
}

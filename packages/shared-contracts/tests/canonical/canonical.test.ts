// covers: AREA-CONTRACTS — canonical helpers: entity ids, failure fingerprints, content/request/search hashes, search text, SHA-256 prefixes, RFC 8785 canonical JSON
import { describe, expect, it } from "vitest";
import { CONTENT_HASH_PREFIX, CanonicalizationError, EntityIdError, assertValidEntityId, canonicalJson as canonicalModuleJson, canonicalSha256 as canonicalModuleSha256, canonicalizeJson, computeFailureFingerprint, computeNodeContentHash, computeRequestHash, computeResultSetHash, computeSearchQueryHash, formatEntityId, isValidEntityId, normalizeNfc, normalizePosixPath, parseEntityId, splitSearchText, stripVolatileFailureTokens, toBareSha256Hex as canonicalModuleToBare, toPrefixedSha256 as canonicalModuleToPrefixed } from "../../src/canonical/index.js";
import { createHash } from "node:crypto";
import fc from "fast-check";
import { DatabaseSync } from "node:sqlite";
import { Sha256HexSchema, Sha256PrefixedSchema, canonicalJson, canonicalSha256, toBareSha256Hex, toPrefixedSha256, type Sha256Prefixed } from "../../src/index.js";

describe("behavior", () => {
describe("canonicalizeJson edge cases", () => {
  it("omits undefined object properties and keeps null", () => {
    expect(canonicalizeJson({ b: 1, a: undefined, c: null })).toBe('{"b":1,"c":null}');
    expect(canonicalizeJson({ z: undefined })).toBe("{}");
  });

  it("normalizes -0 to 0 and rejects non-finite numbers", () => {
    expect(canonicalizeJson(-0)).toBe("0");
    expect(canonicalizeJson({ n: -0 })).toBe(canonicalizeJson({ n: 0 }));
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => canonicalizeJson(value)).toThrow(CanonicalizationError);
      expect(() => canonicalizeJson({ n: value })).toThrow(CanonicalizationError);
    }
    try {
      canonicalizeJson(Number.NaN);
    } catch (error) {
      expect((error as CanonicalizationError).code).toBe("non_finite_number");
    }
  });

  it("rejects raw BigInt and accepts an explicitly serialized string", () => {
    expect(() => canonicalizeJson(1n)).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson({ big: 1n })).toThrow(CanonicalizationError);
    try {
      canonicalizeJson(1n);
    } catch (error) {
      expect((error as CanonicalizationError).code).toBe("bigint");
    }
    expect(canonicalizeJson({ big: "055" })).toBe('{"big":"055"}');
  });

  it("rejects circular references but allows a repeated acyclic object", () => {
    const shared = { a: 1 };
    expect(canonicalizeJson({ x: shared, y: shared })).toBe('{"x":{"a":1},"y":{"a":1}}');
    const cycle: Record<string, unknown> = { a: 1 };
    cycle.self = cycle;
    expect(() => canonicalizeJson(cycle)).toThrow(CanonicalizationError);
    const loop: unknown[] = [];
    loop.push(loop);
    expect(() => canonicalizeJson(loop)).toThrow(CanonicalizationError);
  });

  it("does not mutate the caller's objects or arrays", () => {
    const nested = { b: ["c", { z: 1, a: 2 }] };
    const input = { z: 1, a: "e\u0301", nested };
    const before = structuredClone(input);
    canonicalizeJson(input);
    normalizeNfc(input);
    expect(input).toEqual(before);
    expect(input.nested).toBe(nested);
  });

  it("does not invoke accessors or pollute Object.prototype", () => {
    let reads = 0;
    const boxed = {};
    Object.defineProperty(boxed, "a", {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        return 1;
      },
    });
    expect(() => canonicalizeJson(boxed)).toThrow(CanonicalizationError);
    expect(() => normalizeNfc(boxed)).toThrow(CanonicalizationError);
    expect(reads).toBe(0);

    const carrier = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(carrier, "__proto__", {
      value: { admin: true },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(carrier, "constructor", {
      value: { x: 1 },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(carrier, "hasOwnProperty", {
      value: 1,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(carrier, "toString", {
      value: "kept",
      enumerable: true,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(carrier, "b", {
      value: 2,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(canonicalizeJson(carrier)).toBe(
      '{"__proto__":{"admin":true},"b":2,"constructor":{"x":1},"hasOwnProperty":1,"toString":"kept"}',
    );
    expect("admin" in Object.prototype).toBe(false);

    const normalized = normalizeNfc(carrier) as Record<string, unknown>;
    expect(Object.getPrototypeOf(normalized)).toBe(null);
    expect(Object.prototype.hasOwnProperty.call(normalized, "__proto__")).toBe(true);
    expect(carrier.b).toBe(2);
  });

  it("serializes array holes like JSON and rejects exotic objects", () => {
    expect(canonicalizeJson([1, undefined, 2])).toBe("[1,null,2]");
    const sparse: unknown[] = [];
    sparse[2] = "x";
    expect(canonicalizeJson(sparse)).toBe("[null,null,\"x\"]");
    expect(canonicalizeJson({ keep: 1, drop: () => 1 })).toBe('{"keep":1}');
    expect(() => canonicalizeJson(undefined)).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson(new Date("2026-11-19T00:00:00Z"))).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson(/abc/)).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson(new Map())).toThrow(CanonicalizationError);
  });

  it("ignores inherited properties", () => {
    const proto = { inherited: 1 };
    const value = Object.assign(Object.create(proto) as object, { own: 2 });
    expect(canonicalizeJson(value)).toBe('{"own":2}');
  });
});

describe("normalizeNfc", () => {
  it("composes combining characters and object keys without mutating", () => {
    const nfd = "e\u0301";
    const nfc = "\u00e9";
    expect(normalizeNfc(nfd)).toBe(nfc);
    const input = { [nfd]: [nfd], title: nfd };
    const before = structuredClone(input);
    const normalized = normalizeNfc(input) as { title: string };
    expect(normalized.title).toBe(nfc);
    expect(Object.keys(normalized)).toContain(nfc);
    expect(input).toEqual(before);
    expect(normalizeNfc(normalizeNfc(input))).toEqual(normalized);
  });

  it("rejects keys that collide under NFC", () => {
    const mixed = Object.create(null) as Record<string, number>;
    mixed["e\u0301"] = 1;
    mixed["\u00e9"] = 2;
    expect(() => normalizeNfc(mixed)).toThrow(CanonicalizationError);
    try {
      normalizeNfc(mixed);
    } catch (error) {
      expect((error as CanonicalizationError).code).toBe("nfc_key_collision");
    }
  });
});
});

describe("entity-id", () => {
const CANONICAL_IDS: { prefix: string; sequence: number; id: string }[] = [
  { prefix: "T", sequence: 1, id: "T01" },
  { prefix: "R", sequence: 17, id: "R17" },
  { prefix: "SI-", sequence: 212, id: "SI-212" },
  { prefix: "EC-", sequence: 114, id: "EC-114" },
  { prefix: "C-", sequence: 14, id: "C-014" },
  { prefix: "AC-", sequence: 31, id: "AC-31" },
  { prefix: "A", sequence: 14, id: "A0014" },
  { prefix: "F", sequence: 12, id: "F12" },
  { prefix: "D-", sequence: 12, id: "D-0012" },
  { prefix: "CS-", sequence: 88, id: "CS-88" },
  { prefix: "EV-", sequence: 55120, id: "EV-55120" },
  { prefix: "CCR-", sequence: 14, id: "CCR-14" },
  { prefix: "VR-", sequence: 7781, id: "VR-7781" },
  { prefix: "RS-", sequence: 1, id: "RS-1" },
  { prefix: "SRC-", sequence: 7, id: "SRC-07" },
  { prefix: "W", sequence: 1, id: "W1" },
  { prefix: "S-", sequence: 1, id: "S-1" },
];

describe("formatEntityId", () => {
  it("formats every canonical example and parses it back", () => {
    for (const example of CANONICAL_IDS) {
      expect(formatEntityId(example.prefix, example.sequence)).toBe(example.id);
      expect(isValidEntityId(example.id)).toBe(true);
      expect(parseEntityId(example.id)).toEqual({
        prefix: example.prefix,
        sequence: example.sequence,
      });
      expect(() => assertValidEntityId(example.id)).not.toThrow();
    }
  });

  it("grows past the pad width instead of truncating", () => {
    expect(formatEntityId("T", 99)).toBe("T99");
    expect(formatEntityId("T", 100)).toBe("T100");
    expect(formatEntityId("A", 9999)).toBe("A9999");
    expect(formatEntityId("A", 10000)).toBe("A10000");
    expect(isValidEntityId("T100")).toBe(true);
    expect(isValidEntityId("A10000")).toBe(true);
    expect(formatEntityId("EV-", 100000)).toBe("EV-100000");
  });

  it("rejects under-padded, over-padded, zero, and unknown forms", () => {
    for (const id of ["T1", "T001", "C-14", "A14", "A00014", "CS-1", "SRC-7", "SI-21", "W01", ""]) {
      expect(isValidEntityId(id)).toBe(false);
      expect(() => parseEntityId(id)).toThrow(EntityIdError);
    }
    expect(isValidEntityId("AC-31")).toBe(true);
    expect(isValidEntityId("A0014")).toBe(true);
    expect(() => formatEntityId("T", 0)).toThrow(EntityIdError);
    expect(() => formatEntityId("T", -1)).toThrow(EntityIdError);
    expect(() => formatEntityId("T", 1.5)).toThrow(EntityIdError);
    expect(() => formatEntityId("NOPE", 1)).toThrow(EntityIdError);
    expect(() => formatEntityId("SI", 212)).toThrow(EntityIdError);
  });

  it("prefers the longest prefix", () => {
    expect(parseEntityId("SRC-07").prefix).toBe("SRC-");
    expect(parseEntityId("S-1").prefix).toBe("S-");
    expect(parseEntityId("CS-88").prefix).toBe("CS-");
    expect(parseEntityId("C-014").prefix).toBe("C-");
    expect(parseEntityId("CCR-14").prefix).toBe("CCR-");
    expect(parseEntityId("AC-31").prefix).toBe("AC-");
    expect(parseEntityId("A0014").prefix).toBe("A");
    expect(parseEntityId("SI-212").prefix).toBe("SI-");
    expect(parseEntityId("RS-1").prefix).toBe("RS-");
    expect(parseEntityId("R17").prefix).toBe("R");
  });
});
});

describe("failure", () => {
describe("computeFailureFingerprint", () => {
  const stable = {
    failureClass: "assertion",
    ruleId: "AC-31",
    filePath: "src/kitchen/print.ts",
    detail: "Expected 10 at line 45 in print.ts:45:12 [2026-11-19T13:05:00.123Z] localhost:54321",
  };

  it("ignores line, timestamp, and port changes and POSIX-normalizes the path", () => {
    const againDetail =
      "Expected 10 at line 99 in print.ts:10:2 [2020-01-01 00:00:00Z] localhost:1234 port 65535";
    expect(stripVolatileFailureTokens(stable.detail ?? "")).toBe(
      stripVolatileFailureTokens(againDetail),
    );
    const again = computeFailureFingerprint(
      "assertion",
      "AC-31",
      "src\\kitchen\\print.ts",
      againDetail,
    );
    expect(computeFailureFingerprint(stable)).toBe(again);
    expect(
      computeFailureFingerprint({ ...stable, filePath: "C:\\src\\kitchen\\print.ts" }),
    ).toBe(computeFailureFingerprint({ ...stable, filePath: "/src/kitchen/print.ts" }));
    expect(computeFailureFingerprint(stable)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("changes when the failure class, rule, or remaining detail changes", () => {
    const base = computeFailureFingerprint(stable);
    expect(computeFailureFingerprint({ ...stable, failureClass: "timeout" })).not.toBe(base);
    expect(computeFailureFingerprint({ ...stable, ruleId: "AC-32" })).not.toBe(base);
    expect(
      computeFailureFingerprint({ ...stable, detail: "Expected 11 at line 45 localhost:1" }),
    ).not.toBe(base);
  });

  it("treats NFD and NFC copies of the same failure as one fingerprint", () => {
    expect(
      computeFailureFingerprint({
        failureClass: "Cafe\u0301",
        ruleId: "AC-31",
        filePath: "src/a.ts",
        detail: "e\u0301",
      }),
    ).toBe(
      computeFailureFingerprint({
        failureClass: "Caf\u00e9",
        ruleId: "AC-31",
        filePath: "src/a.ts",
        detail: "\u00e9",
      }),
    );
  });

  it("normalizes paths and strips only volatile tokens", () => {
    expect(normalizePosixPath("C:\\src\\kitchen\\print.ts")).toBe("/src/kitchen/print.ts");
    expect(normalizePosixPath("src\\kitchen\\print.ts")).toBe("src/kitchen/print.ts");
    expect(normalizePosixPath("/src//kitchen/./print.ts")).toBe("/src/kitchen/print.ts");
    expect(stripVolatileFailureTokens("Expected close at 10:45")).toBe("Expected close at 10:45");
    expect(stripVolatileFailureTokens("boom\n  at print.ts:45:12")).toBe("boom at print.ts");
  });

  it("rejects missing strings", () => {
    expect(() => computeFailureFingerprint("assertion", "AC-31")).toThrow(CanonicalizationError);
  });
});
});

describe("hash", () => {
function referenceDigest(value: unknown): string {
  const text = canonicalizeJson(normalizeNfc(value));
  return `${CONTENT_HASH_PREFIX}${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

describe("content, request, and search hashes", () => {
  const node = {
    kind: "rule",
    title: "Cutoff",
    text: "Orders close at 10:45",
    fields: { feature: "F12", when: "10:45" },
  };

  it("prefixes lowercase sha256 and hashes only kind, title, text, and fields", () => {
    const digest = computeNodeContentHash(node);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digest).toBe(referenceDigest(node));
    expect(computeNodeContentHash({ ...node, fields: undefined })).toBe(
      computeNodeContentHash({ ...node, fields: {} }),
    );
    expect(
      computeNodeContentHash({
        ...node,
        extra: true,
      } as typeof node),
    ).toBe(digest);
  });

  it("is identical for shuffled keys, NFD versus NFC, and -0 versus 0", () => {
    const nfd = "Cafe\u0301";
    const nfc = "Caf\u00e9";
    const left = computeNodeContentHash({
      text: nfd,
      fields: { zeta: -0, alpha: nfd },
      title: nfd,
      kind: "rule",
    });
    const right = computeNodeContentHash({
      kind: "rule",
      title: nfc,
      text: nfc,
      fields: { alpha: nfc, zeta: 0 },
    });
    expect(left).toBe(right);
    expect(left).not.toBe(
      computeNodeContentHash({
        kind: "rule",
        title: nfc,
        text: "other",
        fields: { alpha: nfc, zeta: 0 },
      }),
    );
  });

  it("hashes requests independently of key order", () => {
    const first = computeRequestHash({ op: "edit", payload: { b: 1, a: "e\u0301" } });
    const second = computeRequestHash({ payload: { a: "\u00e9", b: 1 }, op: "edit" });
    expect(first).toBe(second);
    expect(first).not.toBe(computeRequestHash({ op: "edit", payload: { b: 2, a: "\u00e9" } }));
  });

  it("hashes canonical { query, filters } and ignores extra properties", () => {
    const digest = computeSearchQueryHash({
      filters: { kind: "rule", feature: "F12" },
      query: "print rows",
    });
    expect(digest).toBe(
      computeSearchQueryHash({
        query: "print rows",
        filters: { feature: "F12", kind: "rule" },
        unused: true,
      } as { query: string; filters: { kind: string; feature: string } }),
    );
    expect(digest).not.toBe(computeSearchQueryHash({ query: "print", filters: { kind: "rule" } }));
  });

  it("gives the empty result set a stable hash distinct from any hit and ignores order", () => {
    const empty = computeResultSetHash([]);
    const one = computeResultSetHash([{ id: "A", version: 1 }]);
    expect(empty).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(empty).not.toBe(one);
    expect(computeResultSetHash([])).toBe(empty);
    const input = [
      { id: "B", version: 1 },
      { id: "A", version: 2 },
    ];
    const snapshot = input.map((entry) => ({ ...entry }));
    expect(computeResultSetHash(input)).toBe(
      computeResultSetHash([
        { id: "A", version: 2 },
        { id: "B", version: 1 },
      ]),
    );
    expect(input).toEqual(snapshot);
    expect(computeResultSetHash([{ id: "A", version: 1 }])).not.toBe(
      computeResultSetHash([{ id: "A", version: 2 }]),
    );
  });
});
});

describe("properties", () => {
const RUNS = 500;

function hasLoneSurrogate(value: unknown, stack = new Set<object>()): boolean {
  if (typeof value === "string") {
    return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
  }
  if (value === null || typeof value !== "object") return false;
  if (stack.has(value)) return false;
  stack.add(value);
  if (Array.isArray(value)) return value.some((item) => hasLoneSurrogate(item, stack));
  return Object.keys(value).some((key) => {
    if (hasLoneSurrogate(key)) return true;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    return desc !== undefined && hasLoneSurrogate(desc.value, stack);
  });
}

function mapStrings(value: unknown, map: (text: string) => string, stack = new Set<object>()): unknown {
  if (typeof value === "string") return map(value);
  if (value === null || typeof value !== "object") return value;
  if (stack.has(value)) return value;
  stack.add(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, map, stack));
  const copy = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || desc.get || desc.set) continue;
    Object.defineProperty(copy, map(key), {
      value: mapStrings(desc.value, map, stack),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function shuffleKeys(value: unknown, random: () => number, stack = new Set<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (stack.has(value)) return value;
  stack.add(value);
  if (Array.isArray(value)) return value.map((item) => shuffleKeys(item, random, stack));
  const keys = Object.keys(value);
  for (let index = keys.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const current = keys[index];
    const other = keys[swap];
    if (current === undefined || other === undefined) continue;
    keys[index] = other;
    keys[swap] = current;
  }
  const copy = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || desc.get || desc.set) continue;
    Object.defineProperty(copy, key, {
      value: shuffleKeys(desc.value, random, stack),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function canonicalOrCode(value: unknown): { ok: true; text: string } | { ok: false; code: string } {
  try {
    return { ok: true, text: canonicalizeJson(normalizeNfc(value)) };
  } catch (error) {
    if (error instanceof CanonicalizationError) return { ok: false, code: error.code };
    throw error;
  }
}

const nestedJson = fc.jsonValue({
  maxDepth: 4,
  noUnicodeString: false,
  stringUnit: "grapheme",
});

describe("fast-check canonical properties", () => {
  it("is invariant under object-key permutation for 500 nested values", () => {
    fc.assert(
      fc.property(nestedJson, fc.integer(), (value, seed) => {
        fc.pre(!hasLoneSurrogate(value));
        const shuffled = shuffleKeys(value, mulberry32(seed));
        const left = canonicalOrCode(value);
        const right = canonicalOrCode(shuffled);
        expect(left).toEqual(right);
      }),
      { numRuns: RUNS },
    );
  });

  it("treats NFD and NFC nested strings as the same canonical form", () => {
    fc.assert(
      fc.property(nestedJson, (value) => {
        fc.pre(!hasLoneSurrogate(value));
        const nfd = mapStrings(value, (text) => text.normalize("NFD"));
        const nfc = mapStrings(value, (text) => text.normalize("NFC"));
        const left = canonicalOrCode(nfd);
        const right = canonicalOrCode(nfc);
        expect(left).toEqual(right);
        if (left.ok && right.ok) {
          const base = {
            kind: "rule",
            title: "t",
            text: "body",
            fields: nfd,
          };
          expect(computeNodeContentHash(base)).toBe(
            computeNodeContentHash({ ...base, fields: nfc }),
          );
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("hashes -0 and 0 identically inside nested objects", () => {
    fc.assert(
      fc.property(nestedJson, (value) => {
        fc.pre(!hasLoneSurrogate(value));
        const negativeZero = mapStrings(value, (text) => text);
        const withNegative = replaceZeros(negativeZero, -0);
        const withZero = replaceZeros(value, 0);
        expect(canonicalOrCode(withNegative)).toEqual(canonicalOrCode(withZero));
      }),
      { numRuns: RUNS },
    );
  });
});

function replaceZeros(value: unknown, zero: number, stack = new Set<object>()): unknown {
  if (typeof value === "number") return Object.is(value, -0) || value === 0 ? zero : value;
  if (typeof value === "string" || value === null || typeof value !== "object") return value;
  if (stack.has(value)) return value;
  stack.add(value);
  if (Array.isArray(value)) return value.map((item) => replaceZeros(item, zero, stack));
  const copy = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || desc.get || desc.set) continue;
    Object.defineProperty(copy, key, {
      value: replaceZeros(desc.value, zero, stack),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}
});

describe("rfc8785", () => {
const RFC_SAMPLE_HEX = [
  "7b 22 6c 69 74 65 72 61 6c 73 22 3a 5b 6e 75 6c 6c 2c 74 72",
  "75 65 2c 66 61 6c 73 65 5d 2c 22 6e 75 6d 62 65 72 73 22 3a",
  "5b 33 33 33 33 33 33 33 33 33 2e 33 33 33 33 33 33 33 2c 31",
  "65 2b 33 30 2c 34 2e 35 2c 30 2e 30 30 32 2c 31 65 2d 32 37",
  "5d 2c 22 73 74 72 69 6e 67 22 3a 22 e2 82 ac 24 5c 75 30 30",
  "30 66 5c 6e 41 27 42 5c 22 5c 5c 5c 5c 5c 22 2f 22 7d",
]
  .join(" ")
  .replaceAll(" ", "");

/** Parsed form of the object in RFC 8785 section 3.2.2. */
const RFC_SAMPLE = {
  string: "€$\u000F\nA'B\"\\\\\"/",
  numbers: [333333333.33333329, 1e30, 4.5, 0.002, 1e-27],
  literals: [null, true, false],
};

const APPENDIX_B: { hex: string; json: string | null }[] = [
  { hex: "0000000000000000", json: "0" },
  { hex: "8000000000000000", json: "0" },
  { hex: "0000000000000001", json: "5e-324" },
  { hex: "8000000000000001", json: "-5e-324" },
  { hex: "7fefffffffffffff", json: "1.7976931348623157e+308" },
  { hex: "ffefffffffffffff", json: "-1.7976931348623157e+308" },
  { hex: "4340000000000000", json: "9007199254740992" },
  { hex: "c340000000000000", json: "-9007199254740992" },
  { hex: "4430000000000000", json: "295147905179352830000" },
  { hex: "7fffffffffffffff", json: null },
  { hex: "7ff0000000000000", json: null },
  { hex: "44b52d02c7e14af5", json: "9.999999999999997e+22" },
  { hex: "44b52d02c7e14af6", json: "1e+23" },
  { hex: "44b52d02c7e14af7", json: "1.0000000000000001e+23" },
  { hex: "444b1ae4d6e2ef4e", json: "999999999999999700000" },
  { hex: "444b1ae4d6e2ef4f", json: "999999999999999900000" },
  { hex: "444b1ae4d6e2ef50", json: "1e+21" },
  { hex: "3eb0c6f7a0b5ed8c", json: "9.999999999999997e-7" },
  { hex: "3eb0c6f7a0b5ed8d", json: "0.000001" },
  { hex: "41b3de4355555553", json: "333333333.3333332" },
  { hex: "41b3de4355555554", json: "333333333.33333325" },
  { hex: "41b3de4355555555", json: "333333333.3333333" },
  { hex: "41b3de4355555556", json: "333333333.3333334" },
  { hex: "41b3de4355555557", json: "333333333.33333343" },
  { hex: "becbf647612f3696", json: "-0.0000033333333333333333" },
  { hex: "43143ff3c1cb0959", json: "1424953923781206.2" },
];

function numberFromIeeeHex(hex: string): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setBigUint64(0, BigInt(`0x${hex}`));
  return view.getFloat64(0);
}

describe("RFC 8785 vectors", () => {
  it("matches the section 3.2.4 sample byte-for-byte", () => {
    const text = canonicalizeJson(RFC_SAMPLE);
    expect(Buffer.from(text, "utf8").toString("hex")).toBe(RFC_SAMPLE_HEX);
    expect(text.includes(" ")).toBe(false);
    expect(JSON.parse(text)).toEqual(JSON.parse(Buffer.from(RFC_SAMPLE_HEX, "hex").toString("utf8")));
  });

  it("serializes every Appendix B number sample", () => {
    for (const sample of APPENDIX_B) {
      const value = numberFromIeeeHex(sample.hex);
      if (sample.json === null) {
        expect(() => canonicalizeJson(value)).toThrow(CanonicalizationError);
        continue;
      }
      expect(canonicalizeJson(value)).toBe(sample.json);
    }
  });

  it("sorts the section 3.2.3 property names by UTF-16 code unit", () => {
    const sorting = {
      "\u20ac": "Euro Sign",
      "\r": "Carriage Return",
      "\ufb33": "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "\ud83d\ude00": "Emoji: Grinning Face",
      "\u0080": "Control",
      "\u00f6": "Latin Small Letter O With Diaeresis",
    };
    const expectedOrder = [
      ["\r", "Carriage Return"],
      ["1", "One"],
      ["\u0080", "Control"],
      ["\u00f6", "Latin Small Letter O With Diaeresis"],
      ["\u20ac", "Euro Sign"],
      ["\u{1F600}", "Emoji: Grinning Face"],
      ["\ufb33", "Hebrew Letter Dalet With Dagesh"],
    ] as const;
    const expected = `{${expectedOrder
      .map(([key, item]) => `${JSON.stringify(key)}:${JSON.stringify(item)}`)
      .join(",")}}`;
    expect(canonicalizeJson(sorting)).toBe(expected);
    const output = canonicalizeJson(sorting);
    const positions = expectedOrder.map(([, item]) => output.indexOf(JSON.stringify(item)));
    expect(positions.every((position, index) => index === 0 || position > (positions[index - 1] ?? -1))).toBe(
      true,
    );
  });

  it("keeps surrogate pairs as UTF-8 characters and rejects lone surrogates", () => {
    const grinning = "\u{1F600}";
    expect(canonicalizeJson(grinning)).toBe(`"${grinning}"`);
    expect(canonicalizeJson("\uD83D\uDE00")).toBe(canonicalizeJson(grinning));
    expect(canonicalizeJson(grinning).includes("\\u")).toBe(false);
    expect(() => canonicalizeJson("\uDEAD")).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson("\uD800")).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson("a\uD800b")).toThrow(CanonicalizationError);
    expect(() => canonicalizeJson({ "\uDEAD": 1 })).toThrow(CanonicalizationError);
    try {
      canonicalizeJson("\uDEAD");
    } catch (error) {
      expect(error).toBeInstanceOf(CanonicalizationError);
      expect((error as CanonicalizationError).code).toBe("lone_surrogate");
    }
  });

  it("canonicalizes the Appendix E string-subtype example", () => {
    expect(
      canonicalizeJson({
        time: "2019-01-28T07:45:10Z",
        big: "055",
        val: 3.5,
      }),
    ).toBe('{"big":"055","time":"2019-01-28T07:45:10Z","val":3.5}');
  });

  it("uses minimal string escapes and leaves solidus and line separators raw", () => {
    expect(canonicalizeJson("\u0000")).toBe('"\\u0000"');
    expect(canonicalizeJson("\u000f")).toBe('"\\u000f"');
    expect(canonicalizeJson("\b\t\n\f\r")).toBe('"\\b\\t\\n\\f\\r"');
    expect(canonicalizeJson('"\\')).toBe('"\\"\\\\"');
    expect(canonicalizeJson("/")).toBe('"/"');
    expect(canonicalizeJson("\u2028\u2029")).toBe('"\u2028\u2029"');
    expect(canonicalizeJson("\u007f")).toBe('"\u007f"');
  });
});
});

describe("search-text", () => {
function ftsMatches(body: string, match: string): boolean {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE VIRTUAL TABLE docs USING fts5(body, tokenize = 'unicode61 remove_diacritics 2')",
  );
  db.prepare("INSERT INTO docs(body) VALUES (?)").run(body);
  const row = db.prepare("SELECT rowid FROM docs WHERE docs MATCH ?").get(match);
  db.close();
  return row !== undefined;
}

describe("splitSearchText", () => {
  it("matches schema-test.js on the indexed kitchen strings", () => {
    expect(splitSearchText("toPrintRows")).toBe("toPrintRows to Print Rows");
    expect(splitSearchText("Map totals with toPrintRows")).toBe(
      "Map totals with toPrintRows Map totals with to Print Rows",
    );
    expect(splitSearchText("Orders close at 10:45 Europe/Berlin")).toBe(
      "Orders close at 10:45 Europe/Berlin Orders close at 10 45 Europe Berlin",
    );
    expect(ftsMatches(splitSearchText("Map totals with toPrintRows"), "print AND rows")).toBe(true);
    expect(ftsMatches(splitSearchText("Orders close at 10:45 Europe/Berlin"), "close AND 10")).toBe(
      true,
    );
    expect(ftsMatches(splitSearchText("Orders close at 10:30"), "close AND 10")).toBe(true);
  });

  it("splits camelCase, PascalCase, acronyms, separators, and paths", () => {
    expect(splitSearchText("XMLHttpRequest")).toBe("XMLHttpRequest XML Http Request");
    expect(splitSearchText("HTTPServer")).toBe("HTTPServer HTTP Server");
    expect(splitSearchText("getURLForID")).toBe("getURLForID get URL For ID");
    expect(splitSearchText("PrintRows")).toBe("PrintRows Print Rows");
    expect(splitSearchText("snake_case")).toBe("snake_case snake case");
    expect(splitSearchText("kebab-case")).toBe("kebab-case kebab case");
    expect(splitSearchText("src/app/kitchen")).toBe("src/app/kitchen src app kitchen");
    expect(splitSearchText("file.name")).toBe("file.name file name");
    expect(splitSearchText("a.b:c")).toBe("a.b:c a b c");
    expect(splitSearchText("XMLHttpRequest")).toContain("XMLHttpRequest");
    expect(splitSearchText("XMLHttpRequest")).toContain("XML Http Request");
  });

  it("returns an empty string for empty and nullish input", () => {
    expect(splitSearchText("")).toBe("");
    expect(splitSearchText(null)).toBe("");
    expect(splitSearchText(undefined)).toBe("");
    expect(splitSearchText(0)).toBe("");
    expect(splitSearchText(false)).toBe("");
  });
});
});

describe("sha256-prefix", () => {
const SAMPLE_HEX = createHash("sha256").update("ef-harness-c02", "utf8").digest("hex");

describe("lossless SHA-256 prefix helpers and schemas", () => {
  it("round-trips bare and sha256:-prefixed lowercase digests losslessly", () => {
    const prefixed: Sha256Prefixed = toPrefixedSha256(SAMPLE_HEX);
    expect(prefixed).toBe(`sha256:${SAMPLE_HEX}`);
    expect(toBareSha256Hex(prefixed)).toBe(SAMPLE_HEX);
    expect(toBareSha256Hex(SAMPLE_HEX)).toBe(SAMPLE_HEX);
    expect(toPrefixedSha256(prefixed)).toBe(prefixed);

    expect(Sha256HexSchema.safeParse(SAMPLE_HEX).success).toBe(true);
    expect(Sha256PrefixedSchema.safeParse(prefixed).success).toBe(true);
    expect(Sha256HexSchema.safeParse(prefixed).success).toBe(false);
    expect(Sha256PrefixedSchema.safeParse(SAMPLE_HEX).success).toBe(false);

    expect(canonicalModuleToPrefixed(SAMPLE_HEX)).toBe(prefixed);
    expect(canonicalModuleToBare(prefixed)).toBe(SAMPLE_HEX);
  });

  it("rejects uppercase hex, wrong lengths, and non-hex strings", () => {
    const upperHex = SAMPLE_HEX.toUpperCase();
    const invalidInputs = [
      "",
      "sha256:",
      upperHex,
      `sha256:${upperHex}`,
      `SHA256:${SAMPLE_HEX}`,
      SAMPLE_HEX.slice(0, 63),
      `${SAMPLE_HEX}0`,
      `sha256:${SAMPLE_HEX.slice(0, 63)}`,
      `sha256:${SAMPLE_HEX}a`,
      "g".repeat(64),
      `sha256:${"g".repeat(64)}`,
      ` ${SAMPLE_HEX}`,
      `sha256: ${SAMPLE_HEX}`,
      "md5:d41d8cd98f00b204e9800998ecf8427e",
    ];

    for (const candidate of invalidInputs) {
      expect(() => toPrefixedSha256(candidate)).toThrow(CanonicalizationError);
      expect(() => toBareSha256Hex(candidate)).toThrow(CanonicalizationError);
      expect(Sha256PrefixedSchema.safeParse(candidate).success).toBe(false);
      expect(Sha256HexSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("exports canonicalJson and canonicalSha256 matching RFC 8785 deterministic output", () => {
    const left = { b: -0, a: "hello", nested: { z: true, y: [1, 2] } };
    const right = { nested: { y: [1, 2], z: true }, a: "hello", b: 0 };

    const expectedJson = '{"a":"hello","b":0,"nested":{"y":[1,2],"z":true}}';
    expect(canonicalJson(left)).toBe(expectedJson);
    expect(canonicalJson(right)).toBe(expectedJson);
    expect(canonicalModuleJson(left)).toBe(canonicalizeJson(left));

    const expectedDigest = `sha256:${createHash("sha256").update(expectedJson, "utf8").digest("hex")}`;
    const actualDigest = canonicalSha256(left);
    expect(actualDigest).toBe(expectedDigest);
    expect(canonicalSha256(right)).toBe(expectedDigest);
    expect(canonicalModuleSha256(left)).toBe(expectedDigest);
    expect(Sha256PrefixedSchema.safeParse(actualDigest).success).toBe(true);
  });
});
});

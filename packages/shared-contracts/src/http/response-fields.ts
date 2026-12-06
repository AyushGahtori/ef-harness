/**
 * Names a check may read on an HTTP JSON body.
 * An object reports its own keys. An array of objects reports the element keys.
 * A wrapper such as `{ products: Product[] }` keeps `products` and does not
 * inline Product's columns or a singular component name.
 */

export type ResponseShape = "envelope" | "object" | "array" | "empty";

export interface DescribedResponse {
  readonly known: boolean;
  readonly shape: ResponseShape;
  readonly fields: readonly string[];
  readonly collectionField: string | null;
}

export interface AssertionFieldReads {
  readonly response: readonly string[];
  readonly query: readonly string[];
  readonly body: readonly string[];
}

interface SchemaNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly items?: SchemaNode;
  readonly allOf?: readonly SchemaNode[];
  readonly anyOf?: readonly SchemaNode[];
  readonly oneOf?: readonly SchemaNode[];
}

const UNKNOWN: DescribedResponse = { known: false, shape: "empty", fields: [], collectionField: null };

export function describeResponse(
  value: unknown,
  components: Readonly<Record<string, unknown>> = {},
): DescribedResponse {
  if (value === null || value === undefined) return UNKNOWN;
  const normalized = normalizeSchema(value);
  if (!normalized) return UNKNOWN;
  const library = normalizeComponents(components);
  const variants = variantNodes(normalized, library);
  if (variants.length > 1) return intersectDescriptions(variants.map((node) => describeNode(node, library)));
  return describeNode(variants[0] ?? flattenNode(normalized, library, new Set()), library);
}

export function buildListAssertion(response: DescribedResponse): string {
  if (response.shape === "envelope" && response.collectionField && response.fields.includes(response.collectionField)) {
    return `expect(res.status).toBe(200)\nexpect(Array.isArray(res.body.${response.collectionField})).toBe(true)`;
  }
  if (response.shape === "array") {
    return "expect(res.status).toBe(200)\nexpect(Array.isArray(res.body)).toBe(true)";
  }
  const field = response.fields[0];
  if (!field) return "expect(res.status).toBe(200)";
  return `expect(res.status).toBe(200)\nexpect(res.body.${field} ?? null).not.toBeNull()`;
}

export function buildGetAssertion(response: DescribedResponse): string {
  if (response.fields.includes("id")) {
    return "expect(res.status).toBe(200)\nexpect(res.body.id ?? null).not.toBeNull()";
  }
  return buildListAssertion(response);
}

export function buildCreateAssertion(response: DescribedResponse): string {
  return withStatus(buildListAssertion(response), 201);
}

export function buildUpdateAssertion(response: DescribedResponse): string {
  return buildListAssertion(response);
}

export function buildUnauthorizedAssertion(status: 401 | 403): string {
  return `expect(res.status).toBe(${status})\nexpect(res.body ?? null).toBeNull()`;
}

export function responseFieldMismatch(input: {
  readonly checkId: string;
  readonly route: string;
  readonly reads: readonly string[];
  readonly responseFields: readonly string[];
}): string | null {
  return missingFieldMessage(input.checkId, input.route, input.reads, input.responseFields, "response", "does not return", "Response fields");
}

export function queryFieldMismatch(input: {
  readonly checkId: string;
  readonly route: string;
  readonly reads: readonly string[];
  readonly queryFields: readonly string[];
}): string | null {
  return missingFieldMessage(input.checkId, input.route, input.reads, input.queryFields, "query", "does not accept", "Query fields");
}

export function bodyFieldMismatch(input: {
  readonly checkId: string;
  readonly route: string;
  readonly reads: readonly string[];
  readonly bodyFields: readonly string[];
}): string | null {
  return missingFieldMessage(input.checkId, input.route, input.reads, input.bodyFields, "body", "does not accept", "Body fields");
}

export function assertionFieldReads(assertion: string): AssertionFieldReads {
  return {
    response: unique(readNames(assertion, RESPONSE_FIELD)),
    query: unique(readNames(assertion, QUERY_FIELD)),
    body: unique(readNames(assertion, REQUEST_BODY_FIELD)),
  };
}

const RESPONSE_FIELD = [
  /(?:\bres|\bresponse)\.body\??\.([A-Za-z_][\w]*)/g,
  /(?:\bres|\bresponse)\.body\??\[\s*["']([A-Za-z_][\w]*)["']\s*\]/g,
];
const QUERY_FIELD = [
  /(?:\breq|\brequest)\.query\??\.([A-Za-z_][\w]*)/g,
  /searchParams\.get\(\s*["']([A-Za-z_][\w]*)["']\s*\)/g,
];
const REQUEST_BODY_FIELD = [/(?:\breq|\brequest)\.body\??\.([A-Za-z_][\w]*)/g];

function missingFieldMessage(
  checkId: string,
  route: string,
  reads: readonly string[],
  fields: readonly string[],
  kind: "response" | "query" | "body",
  verb: "does not return" | "does not accept",
  label: "Response fields" | "Query fields" | "Body fields",
): string | null {
  for (const field of reads) {
    if (!fields.includes(field)) {
      return `Check ${checkId} reads ${kind} field '${field}', which ${route} ${verb}. ${label}: ${fields.join(", ")}`;
    }
  }
  return null;
}

function describeNode(node: SchemaNode, components: Readonly<Record<string, SchemaNode>>): DescribedResponse {
  const flat = flattenNode(node, components, new Set());
  if (isArrayNode(flat)) {
    return { known: true, shape: "array", fields: itemFields(flat, components), collectionField: null };
  }
  const keys = flat.properties ? Object.keys(flat.properties) : [];
  if (keys.length === 0) return { known: true, shape: "empty", fields: [], collectionField: null };
  const arrays = keys.filter((key) => {
    const child = flat.properties?.[key];
    return child ? isArrayNode(flattenNode(child, components, new Set())) : false;
  });
  if (arrays.length > 0) {
    return {
      known: true,
      shape: "envelope",
      fields: keys,
      collectionField: arrays.length === 1 ? (arrays[0] ?? null) : null,
    };
  }
  return { known: true, shape: "object", fields: keys, collectionField: null };
}

function itemFields(node: SchemaNode, components: Readonly<Record<string, SchemaNode>>): readonly string[] {
  if (!node.items) return [];
  const item = flattenNode(node.items, components, new Set());
  if (!item.properties) return [];
  return Object.keys(item.properties);
}

function variantNodes(node: SchemaNode, components: Readonly<Record<string, SchemaNode>>): readonly SchemaNode[] {
  const flat = flattenNode(node, components, new Set());
  const alts = flat.anyOf ?? flat.oneOf;
  if (!alts || alts.length === 0) return [flat];
  return alts.map((alt) => flattenNode(alt, components, new Set()));
}

function intersectDescriptions(descriptions: readonly DescribedResponse[]): DescribedResponse {
  const known = descriptions.filter((item) => item.known);
  if (known.length === 0) return UNKNOWN;
  const first = known[0];
  if (!first) return UNKNOWN;
  const fields = first.fields.filter((field) => known.every((item) => item.fields.includes(field)));
  const collection = known.every((item) => item.collectionField === first.collectionField) ? first.collectionField : null;
  const shape = known.every((item) => item.shape === first.shape) ? first.shape : fields.length > 0 ? "object" : "empty";
  return {
    known: true,
    shape: collection ? "envelope" : shape === "array" ? "array" : fields.length > 0 ? "object" : "empty",
    fields,
    collectionField: collection && fields.includes(collection) ? collection : null,
  };
}

function flattenNode(node: SchemaNode, components: Readonly<Record<string, SchemaNode>>, seen: ReadonlySet<string>): SchemaNode {
  const current = deref(node, components, seen);
  if (!current.allOf || current.allOf.length === 0) return current;
  const properties: Record<string, SchemaNode> = { ...(current.properties ?? {}) };
  let items = current.items;
  let type = current.type;
  for (const part of current.allOf) {
    const flat = flattenNode(part, components, seen);
    if (flat.properties) {
      for (const [key, value] of Object.entries(flat.properties)) properties[key] = value;
    }
    if (items === undefined && flat.items) items = flat.items;
    if (type === undefined && flat.type) type = flat.type;
  }
  return {
    ...(type !== undefined ? { type } : {}),
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(items !== undefined ? { items } : {}),
  };
}

function deref(node: SchemaNode, components: Readonly<Record<string, SchemaNode>>, seen: ReadonlySet<string>): SchemaNode {
  if (!node.$ref) return node;
  if (seen.has(node.$ref)) return {};
  const name = node.$ref.split("/").pop() ?? node.$ref;
  const target = components[name] ?? components[node.$ref];
  if (!target) return {};
  const next = new Set(seen);
  next.add(node.$ref);
  return deref(target, components, next);
}

function isArrayNode(node: SchemaNode): boolean {
  const types = declaredTypes(node);
  if (types.includes("array")) return true;
  return node.items !== undefined && node.properties === undefined && !types.includes("object");
}

function declaredTypes(node: SchemaNode): readonly string[] {
  const type = node.type;
  if (type === undefined) return [];
  if (typeof type === "string") return [type];
  return type.filter((item): item is string => typeof item === "string");
}

function normalizeComponents(components: Readonly<Record<string, unknown>>): Readonly<Record<string, SchemaNode>> {
  const library: Record<string, SchemaNode> = {};
  for (const [name, value] of Object.entries(components)) {
    const node = normalizeSchema(value);
    if (node) library[name] = node;
  }
  return library;
}

function normalizeSchema(value: unknown): SchemaNode | null {
  const zod = zodSchema(value);
  if (zod) return zod;
  if (!isRecord(value)) return null;
  const node: SchemaNode = {
    ...(typeof value.$ref === "string" ? { $ref: value.$ref } : {}),
    ...(typeof value.type === "string" || isStringArray(value.type) ? { type: value.type } : {}),
    ...(isRecord(value.properties) ? { properties: recordSchema(value.properties) } : {}),
    ...(value.items !== undefined ? { items: normalizeSchema(value.items) ?? {} } : {}),
    ...(Array.isArray(value.allOf) ? { allOf: value.allOf.map((item) => normalizeSchema(item) ?? {}) } : {}),
    ...(Array.isArray(value.anyOf) ? { anyOf: value.anyOf.map((item) => normalizeSchema(item) ?? {}) } : {}),
    ...(Array.isArray(value.oneOf) ? { oneOf: value.oneOf.map((item) => normalizeSchema(item) ?? {}) } : {}),
  };
  if (Object.keys(node).length === 0 && !isRecord(value.properties)) return isRecord(value) ? {} : null;
  return node;
}

function recordSchema(value: Readonly<Record<string, unknown>>): Readonly<Record<string, SchemaNode>> {
  const properties: Record<string, SchemaNode> = {};
  for (const [key, child] of Object.entries(value)) {
    properties[key] = normalizeSchema(child) ?? {};
  }
  return properties;
}

function zodSchema(value: unknown): SchemaNode | null {
  if (!isRecord(value) || !isRecord(value._def)) return null;
  const typeName = value._def.typeName;
  if (typeof typeName !== "string") return null;
  if (typeName === "ZodObject") {
    const shape = value._def.shape;
    const raw = typeof shape === "function" ? shape() : shape;
    if (!isRecord(raw)) return { type: "object", properties: {} };
    return { type: "object", properties: recordSchema(raw) };
  }
  if (typeName === "ZodArray") {
    return { type: "array", items: zodSchema(value._def.type) ?? {} };
  }
  if (typeName === "ZodOptional" || typeName === "ZodNullable" || typeName === "ZodDefault") {
    return zodSchema(value._def.innerType);
  }
  if (typeName === "ZodEffects") return zodSchema(value._def.schema);
  if (typeName === "ZodIntersection") {
    return { allOf: [zodSchema(value._def.left) ?? {}, zodSchema(value._def.right) ?? {}] };
  }
  if (typeName === "ZodUnion" || typeName === "ZodDiscriminatedUnion") {
    const options = Array.isArray(value._def.options) ? value._def.options : [];
    return { anyOf: options.map((option) => zodSchema(option) ?? {}) };
  }
  return {};
}

function withStatus(assertion: string, status: number): string {
  return assertion.replace("expect(res.status).toBe(200)", `expect(res.status).toBe(${status})`);
}

function readNames(assertion: string, patterns: readonly RegExp[]): string[] {
  const names: string[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of assertion.matchAll(pattern)) {
      const name = match[1];
      if (name) names.push(name);
    }
  }
  return names;
}

function unique(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    names.push(value);
  }
  return names;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

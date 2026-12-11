// covers: AREA-CONTRACTS — response field contract
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  assertionFieldReads,
  bodyFieldMismatch,
  buildCreateAssertion,
  buildGetAssertion,
  buildListAssertion,
  buildUnauthorizedAssertion,
  buildUpdateAssertion,
  describeResponse,
  queryFieldMismatch,
  responseFieldMismatch,
} from "../../src/http/response-fields.js";

const product = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    price_cents: { type: "integer" },
    status: { type: "string" },
  },
};

const components = { Product: product };

describe("response field contract", () => {
  it("keeps a collection key and does not inline item columns", () => {
    const described = describeResponse(
      {
        type: "object",
        properties: {
          products: { type: "array", items: { $ref: "#/components/schemas/Product" } },
        },
      },
      components,
    );
    expect(described).toEqual({
      known: true,
      shape: "envelope",
      fields: ["products"],
      collectionField: "products",
    });
    expect(buildListAssertion(described)).toContain("res.body.products");
    expect(buildListAssertion(described)).not.toContain("price_cents");
    expect(buildGetAssertion(described)).toContain("res.body.products");
    expect(buildGetAssertion(described)).not.toContain(".id");
    expect(buildCreateAssertion(described)).toContain("toBe(201)");
    expect(buildUpdateAssertion(described)).toContain("res.body.products");
    expect(
      responseFieldMismatch({
        checkId: "check-productcatalog-api-list",
        route: "/api/admin/products",
        reads: ["products"],
        responseFields: described.fields,
      }),
    ).toBeNull();
  });

  it("does not invent products for a bare object, a bare array, or a zod object", () => {
    const bare = describeResponse(product);
    expect(bare.shape).toBe("object");
    expect(bare.fields).toEqual(["id", "title", "price_cents", "status"]);
    expect(bare.fields).not.toContain("products");
    expect(bare.fields).not.toContain("product");
    expect(buildListAssertion(bare)).not.toContain("products");
    expect(buildGetAssertion(bare)).toContain("res.body.id");
    expect(buildCreateAssertion(bare)).toContain("toBe(201)");
    expect(buildUpdateAssertion(bare)).toContain("toBe(200)");

    const list = describeResponse({ type: "array", items: { $ref: "#/components/schemas/Product" } }, components);
    expect(list.shape).toBe("array");
    expect(list.collectionField).toBeNull();
    expect(list.fields).toEqual(["id", "title", "price_cents", "status"]);
    expect(buildListAssertion(list)).toBe("expect(res.status).toBe(200)\nexpect(Array.isArray(res.body)).toBe(true)");
    expect(buildListAssertion(list)).not.toContain(".products");

    const zodEnvelope = describeResponse(
      z.object({
        products: z.array(z.object({ id: z.string(), title: z.string(), price_cents: z.number(), status: z.string() })),
      }),
    );
    expect(zodEnvelope.fields).toEqual(["products"]);
    expect(zodEnvelope.collectionField).toBe("products");

    const zodBare = describeResponse(z.object({ id: z.string(), title: z.string(), price_cents: z.number(), status: z.string() }));
    expect(zodBare.shape).toBe("object");
    expect(zodBare.fields).not.toContain("products");
  });

  it("refuses a list check that reads a field the route does not return", () => {
    const fields = ["product", "id", "title", "price_cents", "status"];
    expect(
      responseFieldMismatch({
        checkId: "check-productcatalog-api-list",
        route: "/api/admin/products",
        reads: ["products"],
        responseFields: fields,
      }),
    ).toBe(
      "Check check-productcatalog-api-list reads response field 'products', which /api/admin/products does not return. Response fields: product, id, title, price_cents, status",
    );
    expect(
      queryFieldMismatch({
        checkId: "check-productcatalog-api-list",
        route: "/api/admin/products",
        reads: ["products"],
        queryFields: ["q"],
      }),
    ).toContain("reads query field 'products'");
    expect(
      bodyFieldMismatch({
        checkId: "check-productcatalog-api-create",
        route: "/api/admin/products",
        reads: ["products"],
        bodyFields: ["title", "price_cents"],
      }),
    ).toContain("reads body field 'products'");
  });

  it("reads only the first body segment and leaves an unauthorized body unnamed", () => {
    expect(assertionFieldReads("expect(Array.isArray(res.body.products)).toBe(true)")).toEqual({
      response: ["products"],
      query: [],
      body: [],
    });
    expect(assertionFieldReads('expect(req.query.q ?? null).not.toBeNull()\nexpect(req.body.title ?? null).not.toBeNull()')).toEqual({
      response: [],
      query: ["q"],
      body: ["title"],
    });
    const denied = buildUnauthorizedAssertion(401);
    expect(denied).toContain("expect(res.status).toBe(401)");
    expect(denied).toContain("expect(res.body ?? null).toBeNull()");
    expect(denied).not.toContain("toBeUndefined");
    expect(assertionFieldReads(denied).response).toEqual([]);
    expect(buildUnauthorizedAssertion(403)).toContain("toBe(403)");
  });
});

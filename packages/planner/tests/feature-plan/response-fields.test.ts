// covers: AREA-PLAN — does not emit a products read for a list route whose schema has no products key
import { describe, expect, it } from "vitest";
import { describeResponse } from "@ef-harness/shared-contracts";

import {
  buildOracleAuthorInput,
  deterministicOracle,
  deterministicOracleRepair,
  fieldBindIssue,
  lintOracleCase,
} from "../../src/feature-plan/index.js";
import type { ContractInput, RequirementInput } from "../../src/feature-plan/index.js";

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

function requirement(ears: string): RequirementInput {
  return {
    id: "REQ-catalog",
    title: "Catalog",
    ears,
    oracleSketch: "list the catalog",
    touches: ["route"],
    trivial: false,
    nodeKind: "spec_item",
    kind: "api",
    entryPoint: "GET /api/admin/products",
    files: ["src/catalog/list.ts"],
    contractId: "C-products",
    entityId: null,
    ruleId: "R-list",
  };
}

function contract(schema: unknown): ContractInput {
  return {
    id: "C-products",
    title: "Admin products",
    entryPoint: "GET /api/admin/products",
    schemaName: "Product",
    route: "/api/admin/products",
    response: describeResponse(schema, components),
    queryFields: ["q"],
    bodyFields: ["title", "price_cents"],
  };
}

describe("planning check field binding", () => {
  it("does not emit a products read for a list route whose schema has no products key", () => {
    const bare = contract(product);
    const input = buildOracleAuthorInput({
      featureId: "F-ProductCatalog",
      requirements: [requirement("The admin lists products for the shop.")],
      contracts: [bare],
      visibleExamples: [],
    });
    const authored = deterministicOracle(input) as { held_back: { assertion: string }[] };
    for (const item of authored.held_back) {
      expect(item.assertion).not.toContain("products");
    }
    expect(
      fieldBindIssue(
        {
          checkId: "check-productcatalog-api-list",
          entryPoint: "GET /api/admin/products",
          assertion: "expect(res.status).toBe(200)\nexpect(Array.isArray(res.body.products)).toBe(true)",
          expected: "200",
        },
        [bare],
      ),
    ).toBe(
      "Check check-productcatalog-api-list reads response field 'products', which /api/admin/products does not return. Response fields: id, title, price_cents, status",
    );
  });

  it("keeps the collection field when the list schema is an envelope", () => {
    const envelope = contract({
      type: "object",
      properties: {
        products: { type: "array", items: { $ref: "#/components/schemas/Product" } },
      },
    });
    const input = buildOracleAuthorInput({
      featureId: "F-ProductCatalog",
      requirements: [requirement("The admin lists products for the shop.")],
      contracts: [envelope],
      visibleExamples: [],
    });
    const authored = deterministicOracle(input) as { held_back: { assertion: string; diversity: string }[] };
    const happy = authored.held_back.find((item) => item.diversity === "happy");
    expect(happy?.assertion).toContain("res.body.products");
    expect(happy?.assertion).not.toContain("price_cents");
    expect(
      fieldBindIssue(
        {
          checkId: "check-productcatalog-api-list",
          entryPoint: "GET /api/admin/products",
          assertion: happy?.assertion ?? "",
          expected: "200",
        },
        [envelope],
      ),
    ).toBeNull();
  });

  it("binds get, create, update, query, and body reads to the schema that route actually has", () => {
    const bare = contract(product);
    expect(
      fieldBindIssue(
        {
          checkId: "check-productcatalog-api-get",
          entryPoint: "GET /api/admin/products/1",
          assertion: "expect(res.status).toBe(200)\nexpect(res.body.id ?? null).not.toBeNull()",
          expected: "200",
        },
        [bare],
      ),
    ).toBeNull();
    expect(
      fieldBindIssue(
        {
          checkId: "check-productcatalog-api-create",
          entryPoint: "POST /api/admin/products",
          assertion: "expect(req.body.products ?? null).not.toBeNull()",
          expected: "201",
        },
        [bare],
      ),
    ).toContain("reads body field 'products'");
    expect(
      fieldBindIssue(
        {
          checkId: "check-productcatalog-api-update",
          entryPoint: "PUT /api/public/products/1",
          assertion: 'expect(req.query.products ?? null).not.toBeNull()',
          expected: "200",
        },
        [{ ...bare, route: "/api/public/products", queryFields: ["cursor"] }],
      ),
    ).toContain("reads query field 'products'");
  });

  it("compares an unauthorized read with the error schema", () => {
    const denied = contract({
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } },
    });
    const withError: ContractInput = {
      ...contract(product),
      route: "/api/onboarding",
      entryPoint: "PUT /api/onboarding",
      errorResponse: denied.response,
    };
    expect(
      fieldBindIssue(
        {
          checkId: "hb-onboarding-negative-unauthorized-put",
          entryPoint: "PUT /api/onboarding",
          assertion: "expect(res.status).toBe(401)\nexpect(res.body.products ?? null).toBeNull()",
          expected: "401",
        },
        [withError],
      ),
    ).toBe(
      "Check hb-onboarding-negative-unauthorized-put reads response field 'products', which /api/onboarding does not return. Response fields: code, message",
    );
    expect(
      fieldBindIssue(
        {
          checkId: "hb-onboarding-negative-unauthorized-put",
          entryPoint: "PUT /api/onboarding",
          assertion: "expect(res.status).toBe(401)\nexpect(res.body ?? null).toBeNull()",
          expected: "401",
        },
        [withError],
      ),
    ).toBeNull();
  });

  it("repairs a negative unauthorized check into a concrete 401 observation", () => {
    const repaired = deterministicOracleRepair({
      held_back: [
        {
          check_id: "hb-onboarding-negative-unauthorized-put",
          requirement_ids: ["REQ-onboarding"],
          input: "{}",
          expected: "401",
          rule_id: null,
          diversity: "negative",
          kind: "api",
          entry_point: "PUT /api/onboarding",
          assertion: "expect(res.body.profile).toBeUndefined()",
        },
      ],
    }) as { held_back: { assertion: string; expected: string }[] };
    const assertion = repaired.held_back[0]?.assertion ?? "";
    expect(assertion).toContain("expect(res.status).toBe(401)");
    expect(assertion).toContain("expect(res.body ?? null).toBeNull()");
    expect(assertion).not.toContain("toBeUndefined");
    expect(
      lintOracleCase({
        assertion,
        input: "{}",
        expected: "401",
        entryPoint: "PUT /api/onboarding",
        kind: "api",
      }),
    ).toEqual([]);
    expect(
      lintOracleCase({
        assertion: "expect(res.status).toBe(403)\nexpect(res.body).toBeUndefined()",
        input: "{}",
        expected: "403",
        entryPoint: "PUT /api/onboarding",
        kind: "api",
      }),
    ).toEqual([]);
  });
});

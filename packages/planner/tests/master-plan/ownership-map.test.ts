// covers: AREA-PLAN — maps each endpoint and entity write to exactly one owner
import { describe, expect, it } from "vitest";

import {
  MasterPlanOrchestrator,
  buildOwnershipMap,
  mergeFeatureEdges,
  ownershipFor,
  usdDecimalToMicroUnits,
} from "../../src/master-plan/index.js";
import type { FeatureInput, OwnershipInput } from "../../src/master-plan/index.js";

/** SwipeMatch-shaped: alphabetical order would put F-Checkout and F-Deck first. */
function swipeMatch(): OwnershipInput {
  return {
    features: [
      { id: "F-Auth", dependsOn: [] },
      { id: "F-Checkout", dependsOn: [] },
      { id: "F-Deck", dependsOn: [] },
      { id: "F-Matches", dependsOn: [] },
      { id: "F-Platform", dependsOn: [] },
    ],
    contracts: [
      { id: "contract:store", producer: "F-Platform", consumers: [], schemaText: "interface Store {}" },
      { id: "contract:session", producer: "F-Auth", consumers: ["F-Deck", "F-Matches", "F-Checkout"], route: "GET /api/session" },
      { id: "contract:deck", producer: "F-Deck", consumers: ["F-Matches"], route: "GET /api/deck", schemaText: "type Deck = { cards: Card[] } // reads swipes" },
      { id: "contract:matches", producer: "F-Matches", consumers: ["F-Checkout"], route: "GET /api/matches" },
      { id: "contract:checkout", producer: "F-Checkout", consumers: [], route: "POST /api/checkout" },
    ],
    entities: [
      { id: "entity:Swipe", table: "swipes", owner: "F-Matches" },
      { id: "entity:Order", table: "orders", owner: "F-Checkout" },
      { id: "entity:User", table: "users", owner: "F-Auth" },
    ],
    routes: [{ route: "/api/deck", method: "GET", owner: "F-Deck" }],
  };
}

describe("buildOwnershipMap", () => {
  it("maps each endpoint and entity write to exactly one owner", () => {
    const map = buildOwnershipMap(swipeMatch());
    expect(map.endpointOwner.get("GET /api/deck")).toBe("F-Deck");
    expect(map.endpointOwner.get("POST /api/checkout")).toBe("F-Checkout");
    expect(map.entityWriter.get("entity:Order")).toBe("F-Checkout");
    expect(map.duplicates).toEqual([]);
    expect(map.foundation.store).toEqual(["F-Platform"]);
    expect(map.foundation.session).toEqual(["F-Auth"]);
  });

  it("makes F-Platform and F-Auth upstream of the features that use the store, envelope or session", () => {
    const map = buildOwnershipMap(swipeMatch());
    const has = (from: string, to: string) => map.featureEdges.some((edge) => edge.from === from && edge.to === to);
    for (const to of ["F-Deck", "F-Matches", "F-Checkout"]) {
      expect(has("F-Platform", to), `Platform -> ${to}`).toBe(true);
      expect(has("F-Auth", to), `Auth -> ${to}`).toBe(true);
    }
    expect(has("F-Platform", "F-Auth")).toBe(true);
    expect(has("F-Auth", "F-Platform")).toBe(false);
  });

  it("derives contract producer -> consumer and entity owner -> reader edges", () => {
    const map = buildOwnershipMap(swipeMatch());
    expect(map.featureEdges).toContainEqual({ from: "F-Deck", to: "F-Matches", reason: "contract", via: "contract:deck" });
    // contract:deck mentions "swipes", an entity owned by F-Matches: F-Matches before F-Deck would close a cycle with the
    // contract edge, so that derived edge is skipped and reported instead of silently kept.
    expect(map.skippedEdges.some((edge) => edge.from === "F-Matches" && edge.to === "F-Deck" && edge.reason === "entity")).toBe(true);
  });

  it("reports two owners of one route as a duplicate", () => {
    const input = swipeMatch();
    const map = buildOwnershipMap({
      ...input,
      routes: [...input.routes, { route: "/api/deck", method: "GET", owner: "F-Matches" }],
    });
    expect(map.duplicates).toEqual([{ kind: "route", key: "GET /api/deck", owners: ["F-Deck", "F-Matches"] }]);
  });

  it("reports an entity written by two features and a contract with two producers", () => {
    const input = swipeMatch();
    const map = buildOwnershipMap({
      ...input,
      entities: [...input.entities, { id: "entity:Order", table: "orders", owner: "F-Matches" }],
      contracts: [...input.contracts, { id: "contract:store", producer: "F-Auth", consumers: [] }],
    });
    expect(map.duplicates.map((d) => `${d.kind}:${d.key}`).sort()).toEqual(["contract:contract:store", "entity:entity:Order"]);
  });

  it("never closes a cycle with declared dependencies", () => {
    const input = swipeMatch();
    const map = buildOwnershipMap({
      ...input,
      features: input.features.map((f) => (f.id === "F-Platform" ? { ...f, dependsOn: ["F-Deck"] } : f)),
    });
    const merged = mergeFeatureEdges(
      swipeMatch().features.map((f) => (f.id === "F-Platform" ? { ...f, dependsOn: ["F-Deck"] } : f)),
      map.featureEdges,
    );
    // Platform declared after Deck: the Platform -> Deck foundation edge must be dropped, not looped.
    expect(merged.find((f) => f.id === "F-Deck")!.dependsOn).not.toContain("F-Platform");
    expect(map.skippedEdges.some((edge) => edge.from === "F-Platform" && edge.to === "F-Deck")).toBe(true);
  });

  it("is deterministic and exposes what each feature planner needs", () => {
    const first = buildOwnershipMap(swipeMatch());
    const second = buildOwnershipMap({ ...swipeMatch(), features: [...swipeMatch().features].reverse() });
    expect(second.featureEdges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(first.featureEdges.map((e) => `${e.from}>${e.to}`).sort());
    const forDeck = ownershipFor(first, "F-Deck", swipeMatch().features);
    expect(forDeck.ownedEndpoints).toEqual(["GET /api/deck"]);
    expect(forDeck.upstreamFeatures).toEqual(["F-Auth", "F-Platform"]);
    expect(ownershipFor(first, "F-Checkout", swipeMatch().features).ownedEntities).toEqual(["entity:Order"]);
  });
});

describe("waves with ownership edges", () => {
  function plan(withEdges: boolean) {
    const features: FeatureInput[] = swipeMatch().features.map((f) => ({
      id: f.id,
      title: f.id,
      dependsOn: [],
      specItems: 2,
      ...(f.id === "F-Deck" ? { verticalSlice: true } : {}),
    }));
    const map = buildOwnershipMap(swipeMatch());
    return new MasterPlanOrchestrator({ clock: () => 1_700_000_000_000 }).plan({
      projectId: "p",
      architecture: { schema: "system-architect@1", projectId: "p", projectKind: "web_saas", featureIds: features.map((f) => f.id) },
      features,
      budget: { currency: "usd", totalUnits: usdDecimalToMicroUnits("$5.00") },
      parallelism: { hardwareSlots: 2, providerSlots: 2 },
      createdAt: 1_700_000_000_000,
      ...(withEdges ? { featureEdges: map.featureEdges.map((e) => ({ from: e.from, to: e.to })) } : {}),
    });
  }

  it("puts F-Platform and F-Auth ahead of the features that use them", () => {
    const withEdges = plan(true);
    const waveOf = (id: string) => withEdges.waves.find((w) => w.featureIds.includes(id))!.index;
    expect(waveOf("F-Platform")).toBeLessThanOrEqual(waveOf("F-Auth"));
    for (const id of ["F-Matches", "F-Checkout"]) {
      expect(waveOf("F-Platform")).toBeLessThan(waveOf(id));
      expect(waveOf("F-Auth")).toBeLessThan(waveOf(id));
    }
    expect(withEdges.features.find((f) => f.id === "F-Checkout")!.dependsOn).toEqual(
      expect.arrayContaining(["F-Platform", "F-Auth", "F-Matches"]),
    );
  });

  it("differs from the plan without ownership edges", () => {
    const flat = plan(false).waves.map((w) => w.featureIds.join(","));
    const ordered = plan(true).waves.map((w) => w.featureIds.join(","));
    expect(ordered).not.toEqual(flat);
    expect(ordered.length).toBeGreaterThan(flat.length);
  });
});

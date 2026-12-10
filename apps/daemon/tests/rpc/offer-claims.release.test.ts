// covers: AREA-RPC — offer claims are granted once per offer
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { bootInProcess, type InProcess } from "../bootstrap/in-process.js";
import {
  OFFER_CLAIMS_META,
  WELCOME_RUN_META,
  claimOffer,
  offerRunFor,
  readOfferKind,
  type OfferStore,
} from "../../src/rpc/offer-claims.js";

/**
 * `offer.claim` (MUST 6): the per-project "offered" flags that stop two windows on one project from offering the starter or
 * the welcome-back twice, or running Resume twice. The claim table lives in the project's state DB meta; the unit tests use
 * an in-memory store, and the pipe test runs two windows (two pipe clients) against one daemon.
 */

function memoryStore(): OfferStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getMeta: (key) => map.get(key) ?? null,
    setMeta: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("offer claims: the first window to ask wins, per project and per run", () => {
  it("the starter is claimed once per project; the second window is told no", () => {
    const store = memoryStore();
    expect(claimOffer(store, "starter")).toEqual({ claimed: true, key: "starter:project" });
    expect(claimOffer(store, "starter")).toEqual({ claimed: false, key: "starter:project" });
  });

  it("the welcome-back and Resume are claimed once for the current run, and a new run is claimed again", () => {
    const store = memoryStore();
    store.setMeta(WELCOME_RUN_META, "run-1");
    expect(claimOffer(store, "welcome_back").claimed).toBe(true);
    expect(claimOffer(store, "welcome_back").claimed).toBe(false);
    expect(claimOffer(store, "resume").claimed).toBe(true);
    expect(claimOffer(store, "resume").claimed).toBe(false);

    store.setMeta(WELCOME_RUN_META, "run-2");
    expect(claimOffer(store, "welcome_back")).toEqual({ claimed: true, key: "welcome_back:run-2" });
    expect(claimOffer(store, "resume")).toEqual({ claimed: true, key: "resume:run-2" });
  });

  it("the claims are stored in the project's meta, so a later window or a restarted daemon still sees them", () => {
    const store = memoryStore();
    store.setMeta(WELCOME_RUN_META, "run-1");
    claimOffer(store, "resume");
    const stored = JSON.parse(store.map.get(OFFER_CLAIMS_META) ?? "[]") as string[];
    expect(stored).toEqual(["resume:run-1"]);
    // A fresh read of the same store (a second window after a restart) finds the claim already taken.
    expect(claimOffer(store, "resume").claimed).toBe(false);
  });

  it("a corrupt claim record reads as no claims, so the claim is not lost to a parse error", () => {
    const store = memoryStore();
    store.map.set(OFFER_CLAIMS_META, "{not json");
    expect(claimOffer(store, "starter").claimed).toBe(true);
  });

  it("without a welcome-back run, the welcome-back and Resume claim against a 'no-run' key, never the project key", () => {
    const store = memoryStore();
    expect(offerRunFor(store, "welcome_back")).toBe("no-run");
    expect(offerRunFor(store, "starter")).toBe("project");
  });

  it("refuses a kind it does not know, so a typo cannot create a claim nobody checks", () => {
    expect(readOfferKind({ kind: "starter" })).toBe("starter");
    expect(() => readOfferKind({ kind: "resumee" })).toThrow(/offer\.claim needs a kind/);
    expect(() => readOfferKind({})).toThrow(/offer\.claim needs a kind/);
  });
});

describe("offer.claim over the pipe: two windows on one project", () => {
  async function startDaemon(): Promise<{ daemon: InProcess; windowA: Awaited<ReturnType<InProcess["connect"]>>; windowB: Awaited<ReturnType<InProcess["connect"]>> }> {
    const daemon = await bootInProcess();
    const windowA = await daemon.connect();
    const windowB = await daemon.connect();
    // project.create runs git init when the folder has no .git: the marker keeps a fast test from starting a process.
    const workspaceDir = path.join(tempDir("offer-ws"), "app");
    fs.mkdirSync(path.join(workspaceDir, ".git"), { recursive: true });
    await windowA.request("project.create", { workspaceDir, title: "Offer App", workItemId: "WI-offer" });
    return { daemon, windowA, windowB };
  }

  it("the starter, the welcome-back and Resume are each claimed by the first window only", async () => {
    const { daemon, windowA, windowB } = await startDaemon();
    try {
      expect(await windowA.request("offer.claim", { kind: "starter" })).toMatchObject({ claimed: true });
      expect(await windowB.request("offer.claim", { kind: "starter" })).toMatchObject({ claimed: false });

      expect(await windowA.request("offer.claim", { kind: "welcome_back" })).toMatchObject({ claimed: true });
      expect(await windowB.request("offer.claim", { kind: "welcome_back" })).toMatchObject({ claimed: false });

      expect(await windowB.request("offer.claim", { kind: "resume" })).toMatchObject({ claimed: true });
      expect(await windowA.request("offer.claim", { kind: "resume" })).toMatchObject({ claimed: false });
    } finally {
      await daemon.stop();
    }
  });

  it("an unknown kind is refused over the pipe and claims nothing", async () => {
    const { daemon, windowA } = await startDaemon();
    try {
      await expect(windowA.request("offer.claim", { kind: "everything" })).rejects.toThrow(/offer.claim needs a kind/);
      expect(await windowA.request("offer.claim", { kind: "starter" })).toMatchObject({ claimed: true });
    } finally {
      await daemon.stop();
    }
  });
});

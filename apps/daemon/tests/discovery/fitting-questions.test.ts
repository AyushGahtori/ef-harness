// covers: AREA-DISCOVERY — a local app for one place is not asked about time zones, but may be asked for opening hours
import { describe, expect, it } from "vitest";
import { raisedGate } from "../../src/discovery/discovery-catalog.js";
import { asksOpeningHours } from "../../src/discovery/topic-signals.js";

const SALON = "An app for my hair salon. Clients book an appointment with a stylist. I see the bookings on the computer in the salon.";

describe("questions that fit the answers", () => {
  it("chooses the salon's own clock and never asks a one-place app about time zones", () => {
    expect(raisedGate("time.jobs_and_zones", SALON)).toEqual({ raised: false, plain: "one_zone_cutoffs" });
    expect(raisedGate("time.jobs_and_zones", "A to-do list")).toEqual({ raised: false, plain: "no_clock_rules" });
    expect(raisedGate("time.jobs_and_zones", "Clients in other countries book a video call")?.raised).toBe(true);
  });

  it("asks when people can book only if bookings are taken and no hours are named", () => {
    expect(asksOpeningHours(SALON)).toBe(true);
    for (const said of [`${SALON} We are open Tuesday to Saturday.`, `${SALON} Opening hours are 9am to 6pm.`, "A list of my books", "A to-do list"]) {
      expect(asksOpeningHours(said), said).toBe(false);
    }
  });
});

// covers: AREA-PLAN — journey dates are counted from the day of the run, so a plan does not go stale
import { describe, expect, it } from "vitest";
import { localDay, relativeDates, resolveDates, type JourneyStep } from "../../src/feature-plan/index.js";

const PLAN_DAY = "2026-12-24";

describe("a date counted from the day of the run", () => {
  it("is filled in wherever a step holds it", () => {
    const steps: JourneyStep[] = [
      { do: "fill", target: "label=Pickup date", value: "{{today+2}}" },
      { do: "request", method: "POST", path: "/api/orders?day={{today}}", body: '{"pickupAt":"{{today+9}}T10:00"}' },
      { do: "expectBody", contains: "{{ today - 1 }}" },
      { do: "expectOrder", texts: ["{{today}}", "{{today+1}}"] },
    ];
    expect(resolveDates(steps, "2026-12-30")).toEqual([
      { do: "fill", target: "label=Pickup date", value: "2027-01-01" },
      { do: "request", method: "POST", path: "/api/orders?day=2026-12-30", body: '{"pickupAt":"2027-01-08T10:00"}' },
      { do: "expectBody", contains: "2026-12-29" },
      { do: "expectOrder", texts: ["2026-12-30", "2026-12-31"] },
    ]);
  });

  it("is the machine's own day", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05");
  });
});

describe("a fixed date a plan wrote", () => {
  it("in a date field or a request body becomes days from the plan's day, past ones staying past", () => {
    expect(
      relativeDates(
        [
          { do: "fill", target: "label=Pickup date", value: "2026-12-26" },
          { do: "fill", target: "label=Pickup time", value: "2026-12-20T10:00" },
          { do: "request", method: "POST", path: "/api/orders", body: '{"pickupAt":"2026-12-24T11:00"}' },
          // What was sent comes back; how a page writes it is the app's own.
          { do: "expectBody", contains: '"pickupAt":"2026-12-24' },
          { do: "expectValue", target: "label=Pickup date", value: "2026-12-26" },
          { do: "expectText", text: "26 Dec" },
        ],
        PLAN_DAY,
      ),
    ).toEqual([
      { do: "fill", target: "label=Pickup date", value: "{{today+2}}" },
      { do: "fill", target: "label=Pickup time", value: "{{today-4}}T10:00" },
      { do: "request", method: "POST", path: "/api/orders", body: '{"pickupAt":"{{today}}T11:00"}' },
      { do: "expectBody", contains: '"pickupAt":"{{today}}' },
      { do: "expectValue", target: "label=Pickup date", value: "{{today+2}}" },
      { do: "expectText", text: "26 Dec" },
    ]);
  });

  it("stays when it is more than a year away, is only expected, is part of other words, or is no date", () => {
    const steps: JourneyStep[] = [
      { do: "fill", target: "label=Birthday", value: "1990-05-01" },
      { do: "fill", target: "label=Valid until", value: "2030-01-01" },
      { do: "fill", target: "label=Note", value: "closed since 2026-12-01" },
      { do: "fill", target: "label=Day", value: "2026-13-45" },
      { do: "expectText", text: "2026-12-26" },
    ];
    expect(relativeDates(steps, PLAN_DAY)).toEqual(steps);
  });
});

describe("the weekday of a planned date", () => {
  const day = (value: string) => new Date(`${value}T00:00:00Z`).getUTCDay();
  const fill = (value: string) => ({ do: "fill", target: "label=Date", value }) as const;
  // Planned on a Monday: the Tuesday of the week after, the day after, and "in 3 days" as the planner wrote it.
  const planned = relativeDates([fill("2027-01-12"), fill("2027-01-05"), fill("{{today+9}}")], "2027-01-04");

  it.each(["2027-01-04", "2027-01-09", "2027-03-07"])("stays for a fixed date a week or more ahead, run on %s", (run) => {
    const [fixed, near, written] = resolveDates(planned, run) as { value: string }[];
    expect(day(fixed!.value)).toBe(day("2027-01-12"));
    const after = (days: number) => new Date(Date.parse(`${run}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    expect(near!.value).toBe(after(1));
    expect(written!.value).toBe(after(9));
  });
});

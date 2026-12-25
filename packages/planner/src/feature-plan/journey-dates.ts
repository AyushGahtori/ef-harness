/**
 * A journey is run days or months after it was planned, and an app may rightly refuse a date that has passed. So its
 * dates are written as days from the day of the run: {{today}}, {{today+2}}, {{today-1}}, each giving YYYY-MM-DD.
 */
const RELATIVE = /\{\{\s*today\s*(?:([+-])\s*(\d{1,4}))?\s*(?::(sun|mon|tue|wed|thu|fri|sat))?\s*\}\}/g;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
// Day 0 of 1970 was a Thursday.
const weekdayOf = (day: number): number => (((day + 4) % 7) + 7) % 7;
const FIXED = /(?<![\d-])\d{4}-\d{2}-\d{2}(?![\d-])/g;
/** What a date field is filled with: a date, or a date and a time. */
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DAY_MS = 86_400_000;
/** A date further from the plan's day than this is data (a birthday, a licence), not "soon" or "just past". */
const NEAR_DAYS = 366;

const two = (value: number): string => String(value).padStart(2, "0");
/** The machine's own day at this moment. */
export function localDay(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Days since 1970 of a YYYY-MM-DD that is a real date, else null. */
function dayNumber(day: string): number | null {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(day) ? ms / DAY_MS : null;
}

function eachText<T>(value: T, change: (text: string) => string): T {
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => eachText(item, change)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, eachText(item, change)])) as T;
}

/**
 * A date that was fixed a week or more ahead names its weekday and moves on to the next such day, so a shop that is closed
 * on Sundays does not fail the journey on some days. "Tomorrow" and "in 3 days" stay what they are.
 */
export function resolveDates<T>(steps: T, today: string): T {
  const base = dayNumber(today)!;
  return eachText(steps, (text) =>
    text.replace(RELATIVE, (_all, sign: string | undefined, days: string | undefined, weekday: string | undefined) => {
      const day = base + (sign === "-" ? -1 : 1) * Number(days ?? 0);
      const on = weekday === undefined ? -1 : WEEKDAYS.indexOf(weekday);
      return new Date((day + (on < 0 ? 0 : (((on - weekdayOf(day)) % 7) + 7) % 7)) * DAY_MS).toISOString().slice(0, 10);
    }),
  );
}

/**
 * Turns the near dates a journey enters (a date field, a request) into days from the plan's day. The same date is then
 * turned wherever else the journey has it, so what was sent is still what is looked for. Other wordings stay.
 */
export function relativeDates<T>(steps: T, planDay: string): T {
  const base = dayNumber(planDay);
  if (base === null || !Array.isArray(steps)) return steps;
  const entered = (steps as readonly unknown[]).flatMap((step) => {
    const { do: verb, value, body, path } = (step ?? {}) as { do?: unknown; value?: unknown; body?: unknown; path?: unknown };
    if (verb === "fill") return typeof value === "string" && DATE_VALUE.test(value) ? [value] : [];
    return verb === "request" ? [String(path ?? ""), typeof body === "string" ? body : JSON.stringify(body ?? "")] : [];
  });
  const turned = new Map<string, string>();
  for (const day of entered.join(" ").match(FIXED) ?? []) {
    const number = dayNumber(day);
    if (number === null || Math.abs(number - base) > NEAR_DAYS) continue;
    const days = number - base;
    turned.set(day, `{{today${days === 0 ? "" : `${days > 0 ? "+" : ""}${String(days)}`}${days >= 7 ? `:${WEEKDAYS[weekdayOf(number)]!}` : ""}}}`);
  }
  return turned.size === 0 ? steps : eachText(steps, (text) => text.replace(FIXED, (day) => turned.get(day) ?? day));
}

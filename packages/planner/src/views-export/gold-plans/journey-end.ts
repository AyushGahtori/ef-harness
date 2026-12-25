/**
 * What the last wiring task checks: the result of the last steps of a feature's own journey, not only that a page is
 * there. Null when no journey ends in something to look at.
 */
import { parseJourneySteps, type JourneyStep } from "../../feature-plan/journey-steps.js";

const quoted = (text: string): string => JSON.stringify(text);
const on = (target: string): string => `page.locator(${quoted(target)})`;

function assertionOf(step: JourneyStep): string | null {
  switch (step.do) {
    case "expectText":
      return `await expect(page.getByText(${quoted(step.text)}).first()).toBeVisible()`;
    case "expectNoText":
      return `await expect(page.getByText(${quoted(step.text)})).toHaveCount(0)`;
    case "expectGone":
      return `await expect(${on(step.target)}).toHaveCount(0)`;
    case "expectChecked":
      return `await expect(${on(step.target)}).toBeChecked({ checked: ${String(step.checked)} })`;
    case "expectValue":
      return `await expect(${on(step.target)}).toHaveValue(${quoted(step.value)})`;
    case "expectCount":
      return `await expect(${on(step.target)}).toHaveCount(${String(step.count)})`;
    case "expectStatus":
      return `expect(response.status()).toBe(${String(step.status)})`;
    case "expectBody":
      return `expect(await response.text()).toContain(${quoted(step.contains)})`;
    case "expectNoBody":
      return `expect(await response.text()).not.toContain(${quoted(step.contains)})`;
    default:
      return null;
  }
}

function doneBy(step: JourneyStep): string {
  if (step.do === "goto") return `open ${step.path}`;
  if (step.do === "fill") return `fill ${step.target} with ${quoted(step.value)}`;
  if (step.do === "click") return `click ${step.target}`;
  if (step.do === "request") return `send ${step.method} ${step.path}${step.body === undefined ? "" : ` ${step.body}`}`;
  return step.do;
}

export interface JourneyEnd {
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export function journeyEnd(journey: unknown): JourneyEnd | null {
  const steps = parseJourneySteps(journey);
  let last = steps.length - 1;
  while (last >= 0 && assertionOf(steps[last]!) === null) last -= 1;
  if (last < 0) return null;
  let first = last;
  while (first > 0 && assertionOf(steps[first - 1]!) !== null) first -= 1;
  const assertions = steps.slice(first, last + 1).flatMap((step) => assertionOf(step) ?? []);
  const actions = steps.slice(0, first).filter((step) => assertionOf(step) === null);
  return {
    input: `walk the whole journey, ending with: ${actions.slice(-3).map(doneBy).join(", then ")}`,
    expected: steps
      .slice(first, last + 1)
      .map((step) => ("text" in step ? `${step.do === "expectNoText" ? "no longer " : ""}${quoted(step.text)}` : "contains" in step ? `${step.do === "expectNoBody" ? "no " : ""}${quoted(step.contains)}` : "status" in step ? `status ${String(step.status)}` : "target" in step ? `${step.do === "expectGone" ? "gone: " : ""}${step.target}` : ""))
      .filter(Boolean)
      .join(", "),
    assertion: assertions.join("; "),
  };
}

/** The two ways past a planning failure besides Retry: another model, or leaving out the feature that keeps failing. */
import type { HarnessdClient } from "./harnessd/client.js";

export const CHANGE_MODEL_LABEL = "Try another model";
export const leaveOutLabel = (title: string): string => `Leave out "${title}"`;

export type PlanChoice = { readonly method: "plan.changeModel" } | { readonly method: "plan.leaveOutFeature"; readonly featureId: string };

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Features of the design that the failure message names (at most three). Empty when the design cannot be read. */
export async function namedFeatures(
  client: Pick<HarnessdClient, "call">,
  failure: string,
): Promise<readonly { readonly id: string; readonly title: string }[]> {
  try {
    const nodes = rec(rec(rec(await client.call("snapshot.get", {}, { timeoutMs: 15_000 })).architecture).revision).nodes;
    const said = failure.toLowerCase();
    return (Array.isArray(nodes) ? nodes.map(rec) : [])
      .filter((node) => node.kind === "feature" && typeof node.id === "string" && typeof node.title === "string")
      .map((node) => ({ id: String(node.id), title: String(node.title) }))
      .filter((node) => said.includes(node.id.toLowerCase()) || (node.title !== "" && said.includes(node.title.toLowerCase())))
      .slice(0, 3);
  } catch {
    return [];
  }
}

/** Runs the choice (the daemon retries planning itself) and returns what to say. */
export async function runPlanChoice(client: Pick<HarnessdClient, "call">, choice: PlanChoice): Promise<string> {
  const params = choice.method === "plan.leaveOutFeature" ? { featureId: choice.featureId } : {};
  try {
    const result = rec(await client.call(choice.method, params, { timeoutMs: 120_000 }));
    if (result.triggered === false) return typeof result.message === "string" ? result.message : "Planning did not restart. Say /retry to try again.";
    const model = typeof result.model === "string" ? ` with ${result.model}` : "";
    return `Planning restarted${model}. I will post progress here.`;
  } catch (error) {
    return `That did not work: ${error instanceof Error ? error.message : String(error)}`;
  }
}

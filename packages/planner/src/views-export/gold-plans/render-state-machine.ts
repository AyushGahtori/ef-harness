import type { AssembledPlan } from "./assemble.js";

/**
 * Whether `diagrams/state-machine.mmd` is written: the architect supplied one, or an entity declares a
 * state machine. Index and ARCHITECTURE.md both ask this, so a link is printed only for a file that exists.
 */
export function hasStateMachineDiagram(plan: Pick<AssembledPlan, "diagrams" | "entities">): boolean {
  return plan.diagrams.some((diagram) => diagram.slug === "state-machine") || machinesOf(plan).length > 0;
}

/** Entities that declare a state machine with at least one state. */
function machinesOf(plan: Pick<AssembledPlan, "entities">): AssembledPlan["entities"] {
  return plan.entities.filter((entity) => entity.stateMachine !== undefined && entity.stateMachine.states.length > 0);
}

const safeId = (value: string): string => value.replace(/[^A-Za-z0-9_]/g, "_");

/** Mermaid label text: no characters that end a transition label early. */
const label = (value: string): string => value.replace(/[:;#"\n\r]/g, " ").replace(/\s+/g, " ").trim();

/**
 * One `stateDiagram-v2` holding every entity's state machine. Each machine gets its own state ids
 * (prefixed by table and column) so two machines with a state named "paid" never merge.
 */
export function stateMachineDiagram(plan: Pick<AssembledPlan, "entities">): string {
  const lines = ["stateDiagram-v2"];
  for (const entity of machinesOf(plan)) {
    const machine = entity.stateMachine as NonNullable<typeof entity.stateMachine>;
    const prefix = safeId(`${entity.table}_${machine.column}`);
    const id = (state: string): string => `${prefix}_${safeId(state)}`;
    lines.push(`  %% ${entity.table}.${machine.column}`);
    const states = [...new Set(machine.states)];
    for (const state of states) lines.push(`  state "${label(state)}" as ${id(state)}`);
    const first = states[0];
    if (first !== undefined) lines.push(`  [*] --> ${id(first)}`);
    for (const transition of machine.transitions) {
      const guard = transition.guard === undefined ? "" : ` [${label(transition.guard).replace(/[[\]]/g, " ")}]`;
      const trigger = label(transition.trigger);
      lines.push(`  ${id(transition.from)} --> ${id(transition.to)}${trigger.length > 0 || guard.length > 0 ? `: ${trigger}${guard}` : ""}`);
    }
  }
  return lines.join("\n") + "\n";
}

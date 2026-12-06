import type { AssembledPlan, GoldFeature } from "./assemble.js";

/** One feature spec: purpose, ownership, its tasks, the journey check and its seams. */
export function renderFeatureMd(plan: AssembledPlan, feature: GoldFeature): string {
  const tasks = plan.tasks.filter((task) => task.featureId === feature.id);
  const ownedContracts = plan.contracts.filter((contract) => contract.producer === feature.id);
  const consumed = plan.contracts.filter((contract) => contract.consumers.includes(feature.id));
  const entities = plan.entities.filter((entity) => entity.owner === feature.id);
  const lines = [
    `# ${feature.id} ${feature.title}`,
    "",
    "## Purpose",
    "",
    `${feature.title} is delivered by ${String(tasks.length)} task${tasks.length === 1 ? "" : "s"}` +
      (feature.dependsOn.length > 0 ? `, after ${feature.dependsOn.join(", ")}.` : ", with no upstream feature."),
    "",
    "## Owned endpoints",
    "",
    ...(ownedContracts.length > 0
      ? ownedContracts.map((contract) => `- \`${contract.id}\`${contract.route.length > 0 ? ` at \`${contract.route}\`` : ""}`)
      : ["- none"]),
    "",
    "## Owned entities",
    "",
    ...(entities.length > 0
      ? entities.map((entity) => `- \`${entity.table}\` (${entity.id}): ${entity.columns.map((c) => c.name).join(", ")}`)
      : ["- none"]),
    "",
    "## Tasks",
    "",
    "| Task | Title | Wave | Level |",
    "| --- | --- | --- | --- |",
    ...tasks.map(
      (task) =>
        `| Task ${String(task.number ?? 0).padStart(3, "0")} (${task.id}) | ${task.title.replaceAll("|", "/")} | ${String(task.wave)} | ${task.level} |`,
    ),
    "",
    "## Task scopes",
    "",
    ...tasks.flatMap((task) => [
      `### Task ${String(task.number ?? 0).padStart(3, "0")} ${task.title}`,
      "",
      `- Type: ${task.type ?? "leaf"}, wave ${String(task.wave)}, level ${task.level}`,
      `- Write scope: ${task.writeScope.map((item) => `\`${item}\``).join(", ") || "see feature root"}`,
      `- Depends on: ${(task.deps ?? []).map((dep) => (dep.number === null ? `unresolved: ${dep.id}` : `Task ${String(dep.number).padStart(3, "0")}`)).join(", ") || "none"}`,
      `- Visible checks: ${task.checks.map((item) => item.id).join(", ") || "none"}`,
      "",
    ]),
    "## Journey check",
    "",
    ...(feature.journey
      ? [
          `- ${feature.journey.id} (${feature.journey.kind}) \`${feature.journey.entryPoint}\``,
          `- Input: ${feature.journey.input}`,
          `- Expected: ${feature.journey.expected}`,
          feature.journey.assertion.length > 0 ? `- Assertion: \`${feature.journey.assertion}\`` : "",
        ].filter((line) => line.length > 0)
      : ["- none recorded"]),
    "",
    "## Seams",
    "",
    "Provided to other features:",
    "",
    ...(ownedContracts.length > 0
      ? ownedContracts.map((contract) => `- \`${contract.id}\` consumed by ${contract.consumers.join(", ") || "no one yet"}`)
      : ["- none"]),
    "",
    "Consumed from other features:",
    "",
    ...(consumed.length > 0
      ? consumed.map((contract) => `- \`${contract.id}\` produced by ${contract.producer || "unassigned"}`)
      : ["- none"]),
    "",
  ];
  return lines.join("\n");
}

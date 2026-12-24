/**
 * Links between features the plan left out. A feature map says "Tasks builds on Storage", but a planner does not always
 * say which task needs which. Without such a link a task starts before the code it calls exists, and invents it.
 */
interface OrderedTask {
  readonly taskId: string;
  readonly featureId: string;
  readonly dependsOn: readonly string[];
}

/** `builtOn` gives the features a feature depends on. Pairs the plan linked itself are left as planned. */
export function linkFeatures<T extends OrderedTask>(tasks: readonly T[], builtOn: ReadonlyMap<string, readonly string[]>): T[] {
  const featureOf = new Map(tasks.map((task) => [task.taskId, task.featureId]));
  const linked = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => void linked.set(from, (linked.get(from) ?? new Set()).add(to));
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      const feature = featureOf.get(dependency);
      if (feature !== undefined && feature !== task.featureId) link(task.featureId, feature);
    }
  }
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(linked.get(from) ?? [])].some((next) => reaches(next, to, seen));
  };
  const inFeature = new Map<string, T[]>();
  for (const task of tasks) inFeature.set(task.featureId, [...(inFeature.get(task.featureId) ?? []), task]);
  const extra = new Map<string, string[]>();
  for (const feature of inFeature.keys()) {
    for (const base of builtOn.get(feature) ?? []) {
      const below = inFeature.get(base);
      // Never close a circle: then nothing could start.
      if (below === undefined || linked.get(feature)?.has(base) || reaches(base, feature)) continue;
      link(feature, base);
      // The tasks nothing else in that feature waits for: when they are done, all of it is.
      const last = below.filter((task) => !below.some((other) => other.dependsOn.includes(task.taskId)));
      extra.set(feature, [...(extra.get(feature) ?? []), ...last.map((task) => task.taskId)]);
    }
  }
  return tasks.map((task) => {
    const more = extra.get(task.featureId);
    return more === undefined ? task : { ...task, dependsOn: [...new Set([...task.dependsOn, ...more])] };
  });
}

/**
 * Stack names come from the architect's `stack` list, for example "Next.js". Normalise before comparing:
 * lower case, and no dots, spaces, dashes or underscores, so "Next.js", "nextjs" and "NEXT JS" agree.
 */
export function normalizeStackName(name: string): string {
  return name.toLowerCase().replace(/[\s.\-_]/g, "");
}

/** True when any stack name is Next.js. Other stacks keep the existing Phase 0 catalog unchanged. */
export function isNextStack(names: readonly string[] | undefined): boolean {
  return (names ?? []).some((name) => ["nextjs", "next"].includes(normalizeStackName(name)));
}

export type ChangeOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Sends one change and counts it as made only when the backend answers `ok: true`. */
export async function confirmedChange(
  callRpc: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  method: string,
  params: Record<string, unknown>,
): Promise<ChangeOutcome> {
  try {
    const res = (await callRpc(method, params)) as { ok?: boolean } | null;
    return res?.ok === true ? { ok: true } : { ok: false, reason: "the EF backend did not confirm it" };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

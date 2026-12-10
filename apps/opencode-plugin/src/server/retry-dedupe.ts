/**
 * One visible retry per failure (B4.3). A failed planning run may show the retry card inside the chat or follow turn
 * that was open; the native retry form is then skipped for that same failure. The native form still shows when no open
 * turn showed the card.
 */

/** The key a failure is remembered by: its work item, else the project. */
export function failureKeyOf(event: { readonly projectId?: unknown; readonly payload?: unknown }): string {
  const payload = event.payload && typeof event.payload === "object" ? (event.payload as Record<string, unknown>) : {};
  if (typeof payload.workItemId === "string" && payload.workItemId.length > 0) return `work:${payload.workItemId}`;
  const projectId = typeof event.projectId === "string" && event.projectId.length > 0 ? event.projectId : null;
  return `project:${projectId ?? (typeof payload.projectId === "string" ? payload.projectId : "")}`;
}

export interface RetryDedupeTurns {
  afterStreams(callback: () => void): void;
  cardShownFor(key: string): boolean;
}

/**
 * Offers the native retry form for a failure unless a card for that failure was shown in an open turn. The decision waits
 * until the open streams have closed, so a card that is still being attached is counted.
 */
export function offerNativeRetryUnlessShown(turns: RetryDedupeTurns, key: string, offer: () => void): void {
  turns.afterStreams(() => {
    if (!turns.cardShownFor(key)) offer();
  });
}

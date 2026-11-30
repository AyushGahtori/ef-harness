/**
 * Repaint policy for the product shell.
 *
 * The shell renders to a string, and the previous implementation wrote that string into the root on
 * *every* daemon event. Each write rebuilt the whole document, which dropped composer focus, scroll
 * position, and any canvas mounted inside the page. These pure helpers keep the decision (and the
 * list of live surfaces that must survive a repaint) testable without a DOM.
 */

/** A repaint is only worth its DOM cost when the rendered markup actually changed. */
export function shouldRepaint(previousHtml: string, nextHtml: string): boolean {
  return previousHtml !== nextHtml;
}

const PRESERVE_KEY = /data-preserve-keep="([^"]+)"/g;

/**
 * Live surfaces carried across a repaint. A node marked `data-preserve-keep="<key>"` is detached
 * before the markup is replaced and re-inserted into `[data-preserve-slot="<key>"]` afterwards, so
 * its DOM identity and internal state (canvas viewport, scroll offset) survive.
 */
export function preserveKeys(html: string): string[] {
  const keys: string[] = [];
  for (const match of html.matchAll(PRESERVE_KEY)) {
    const key = match[1];
    if (key !== undefined && key.length > 0 && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function preserveSlotSelector(key: string): string {
  return `[data-preserve-slot="${key}"]`;
}

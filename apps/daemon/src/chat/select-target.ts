/**
 * The Canvas node or Preview element the person pointed at in the EF Harness window (P1.3, Vision §5). The OpenCode plugin
 * sends it as `chat.send`'s optional `selectTarget` with each message while it is held. The turn's text then names it,
 * the way attachments are named, so the model edits the component the person pointed at.
 *
 * Read defensively: a malformed target is dropped, never an error, so a message always goes through.
 */

export interface SelectTargetInput {
  readonly kind: "canvas_node" | "preview_element";
  readonly id: string;
  readonly label: string;
  readonly selector?: string;
  readonly route?: string;
  readonly filePath?: string;
  readonly line?: number;
}

const LIMITS = { id: 256, label: 200, selector: 500, route: 300, filePath: 400 } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (cleaned.length === 0) return null;
  return [...cleaned].slice(0, max).join("");
}

/** The target as the plugin sent it, or null when it is missing or not a target the daemon can name. */
export function readSelectTarget(raw: unknown): SelectTargetInput | null {
  if (!isRecord(raw)) return null;
  const id = boundedText(raw.id, LIMITS.id);
  const label = boundedText(raw.label, LIMITS.label);
  if (id === null || label === null) return null;
  const filePath = boundedText(raw.filePath, LIMITS.filePath);
  const line = typeof raw.line === "number" && Number.isInteger(raw.line) && raw.line >= 1 && raw.line <= 10_000_000 ? raw.line : undefined;
  const place = {
    ...(filePath !== null ? { filePath } : {}),
    ...(line !== undefined ? { line } : {}),
  };
  if (raw.kind === "canvas_node") return { kind: "canvas_node", id, label, ...place };
  if (raw.kind === "preview_element") {
    const selector = boundedText(raw.selector, LIMITS.selector);
    if (selector === null) return null;
    const route = boundedText(raw.route, LIMITS.route);
    return { kind: "preview_element", id, label, selector, ...(route !== null ? { route } : {}), ...place };
  }
  return null;
}

/** One line for the model: what the person pointed at, and where it lives when that is known. */
export function describeSelectTarget(target: SelectTargetInput): string {
  const where = target.filePath !== undefined ? ` in ${target.filePath}${target.line !== undefined ? `:${String(target.line)}` : ""}` : "";
  if (target.kind === "canvas_node") return `Canvas node "${target.label}" (id ${target.id})${where}`;
  const route = target.route !== undefined ? `, route ${target.route}` : "";
  return `Preview element "${target.label}" (selector ${target.selector ?? target.id}${route})${where}`;
}

/**
 * The message text with the target named after it, the whole within `maxChars`. The text is cut first, so the line about the
 * target is never the part that gets cut.
 */
export function withSelectTarget(text: string, target: SelectTargetInput | null, maxChars: number): string {
  if (target === null) return text.slice(0, maxChars);
  const suffix = `\n[Talking about: ${describeSelectTarget(target)}]`;
  if (suffix.length >= maxChars) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - suffix.length)}${suffix}`;
}

/**
 * The Canvas node or Preview element the person pointed at (P1.3, Vision §5: "make this use Postgres"). One target at a
 * time: a new selection replaces the old one. Every message the person sends while it is set carries it to harnessd as
 * `chat.send`'s `selectTarget`, until the chip's × clears it, the selection is replaced, the source goes away, or the
 * project changes.
 *
 * This module is pure (no Node or Electron imports), so the window part, the Electron-main part and the server part
 * all validate a target the same way.
 */

export const SELECT_TARGET_LIMITS = {
  id: 256,
  label: 200,
  selector: 500,
  route: 300,
  filePath: 400,
} as const;

/** The chip shows at most this many characters of the label; the full label is its tooltip. */
export const CHIP_LABEL_MAX = 40;

export type SelectTargetKind = "canvas_node" | "preview_element";

export interface CanvasNodeTarget {
  readonly kind: "canvas_node";
  /** The Canvas node id (harnessd's graph node id). */
  readonly id: string;
  readonly label: string;
  readonly filePath?: string;
  readonly line?: number;
}

export interface PreviewElementTarget {
  readonly kind: "preview_element";
  /** The element's DOM path; the same value as `selector`, so one id names one element. */
  readonly id: string;
  readonly label: string;
  readonly selector: string;
  /** The in-app route the preview was on, e.g. `/login`. */
  readonly route?: string;
  readonly filePath?: string;
  readonly line?: number;
}

export type SelectTarget = CanvasNodeTarget | PreviewElementTarget;

/** What the preload and the Electron-main part send and forward: a selection, or the source of the held one went away. */
export type SelectMessage =
  | { readonly op: "select"; readonly target: SelectTarget }
  | { readonly op: "gone"; readonly kind: SelectTargetKind; readonly id: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Trimmed text within `max` characters, control characters replaced; null when nothing usable remains. */
function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (cleaned.length === 0) return null;
  return [...cleaned].slice(0, max).join("");
}

function optionalLine(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10_000_000 ? value : undefined;
}

/**
 * A target from untrusted input (the page, the IPC, an RPC). Required fields that are missing or empty reject the whole
 * target; an optional field that is malformed is dropped, not an error.
 */
export function parseSelectTarget(raw: unknown): SelectTarget | null {
  if (!isRecord(raw)) return null;
  const id = boundedText(raw.id, SELECT_TARGET_LIMITS.id);
  const label = boundedText(raw.label, SELECT_TARGET_LIMITS.label);
  if (id === null || label === null) return null;
  const filePath = boundedText(raw.filePath, SELECT_TARGET_LIMITS.filePath);
  const line = optionalLine(raw.line);
  const place = {
    ...(filePath !== null ? { filePath } : {}),
    ...(line !== undefined ? { line } : {}),
  };
  if (raw.kind === "canvas_node") return { kind: "canvas_node", id, label, ...place };
  if (raw.kind === "preview_element") {
    const selector = boundedText(raw.selector, SELECT_TARGET_LIMITS.selector);
    if (selector === null) return null;
    const route = boundedText(raw.route, SELECT_TARGET_LIMITS.route);
    return {
      kind: "preview_element",
      id,
      label,
      selector,
      ...(route !== null ? { route } : {}),
      ...place,
    };
  }
  return null;
}

/** A message from the preload: `{op: "select", target}` or `{op: "gone", kind, id}`; anything else is null. */
export function readSelectMessage(raw: unknown): SelectMessage | null {
  if (!isRecord(raw)) return null;
  if (raw.op === "select") {
    const target = parseSelectTarget(raw.target);
    return target ? { op: "select", target } : null;
  }
  if (raw.op === "gone") {
    const id = boundedText(raw.id, SELECT_TARGET_LIMITS.id);
    if (id === null || (raw.kind !== "canvas_node" && raw.kind !== "preview_element")) return null;
    return { op: "gone", kind: raw.kind, id };
  }
  return null;
}

/** The label cut to `max` characters with an ellipsis when it is longer. */
export function shortLabel(label: string, max: number = CHIP_LABEL_MAX): string {
  const chars = [...label];
  if (chars.length <= max) return label;
  return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** The chip text, its tooltip (the full label), and which icon the chip shows. */
export function chatTargetChip(target: SelectTarget): { readonly label: string; readonly title: string; readonly icon: SelectTargetKind } {
  return {
    label: `Talking about: ${shortLabel(target.label)}`,
    title: `Talking about: ${target.label}`,
    icon: target.kind,
  };
}

/** Holds the one target of a plugin instance (the server part's copy, or a test's). Listeners hear every change. */
export class ChatTargetStore {
  private value: SelectTarget | null = null;
  private readonly listeners = new Set<() => void>();

  current(): SelectTarget | null {
    return this.value;
  }

  /** Replaces whatever target was held. */
  point(target: SelectTarget): void {
    this.value = target;
    this.emit();
  }

  clear(): void {
    if (this.value === null) return;
    this.value = null;
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

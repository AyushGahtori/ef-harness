/**
 * Speech bubble text and layout (spec §3.8). Pure: text clamping, wrapping, icon choice, and the collision solver.
 * The solver never reads the renderer, so the no-overlap and collapse rules are tested directly.
 */
import type { ActionVerb } from "@ef-harness/shared-contracts";
import { GLYPH_ADVANCE, GLYPH_HEIGHT, LINE_HEIGHT, measureText } from "../atlas/font.js";
import { ICON_SIZE, type IconKey } from "../atlas/props.js";
import { STAGE_HEIGHT, STAGE_WIDTH } from "../layout/scale.js";

/** Bubble text is clamped to this many characters, with an ellipsis (spec §3.8, <= 28 chars). */
export const BUBBLE_TEXT_MAX = 28;
/** More than this many bubbles on screen collapse the lowest-priority ones into a dot (spec §3.8). */
export const BUBBLE_EXPANDED_LIMIT = 6;
export const BUBBLE_PAD_X = 3;
export const BUBBLE_PAD_Y = 2;
export const BUBBLE_TAIL_H = 4;
export const BUBBLE_GAP = 2;
export const COLLAPSED_W = 14;
export const COLLAPSED_H = 10;
/** Space kept clear of the stage edges. */
export const STAGE_MARGIN = 4;
const ELLIPSIS = "...";

/** Clamps text to a maximum length, ending in "..." when it had to be cut. Never returns more than `max` characters. */
export function clampText(text: string, max: number = BUBBLE_TEXT_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - ELLIPSIS.length)).trimEnd()}${ELLIPSIS}`;
}

/** Word wrap to lines of at most `maxChars`. Long words are broken. At most `maxLines` lines; extra text ends in "...". */
export function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  if (maxChars < 4 || maxLines < 1) return [];
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter((w) => w.length > 0);
  const lines: string[] = [];
  let current = "";
  for (const raw of words) {
    let word = raw;
    while (word.length > maxChars) {
      if (current.length > 0) {
        lines.push(current);
        current = "";
        if (lines.length === maxLines) return finishWrapped(lines, maxChars);
      }
      lines.push(word.slice(0, maxChars));
      word = word.slice(maxChars);
      if (lines.length === maxLines) return finishWrapped(lines, maxChars);
    }
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines) return finishWrapped(lines, maxChars);
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.slice(0, maxLines);
}

function finishWrapped(lines: string[], maxChars: number): string[] {
  const last = lines[lines.length - 1] ?? "";
  lines[lines.length - 1] = last.length + ELLIPSIS.length <= maxChars ? `${last}${ELLIPSIS}` : `${last.slice(0, maxChars - ELLIPSIS.length)}${ELLIPSIS}`;
  return lines;
}

/** The pixel icon for an action verb (emoji cannot render in the bitmap font, so pixel icons stand in). */
export function iconForVerb(verb: ActionVerb): IconKey {
  switch (verb) {
    case "Read":
      return "book";
    case "Search":
      return "magnifier";
    case "Write":
      return "keyboard";
    case "Edit":
      return "pencil";
    case "Run":
    case "Test":
      return "flask";
    case "Ask":
      return "question";
    default:
      return "gear";
  }
}

/** Bubble text for a worker's current action: "Read state.sql", clamped to 28 characters. */
export function actionBubbleText(verb: ActionVerb, object: string): string {
  return clampText(`${verb} ${object}`);
}

/** Pixel width of a bubble for its text. The icon and gap add a fixed slot. */
export function bubbleWidth(text: string, hasIcon: boolean): number {
  const iconSlot = hasIcon ? ICON_SIZE + 2 : 0;
  return BUBBLE_PAD_X * 2 + iconSlot + Math.max(1, measureText(text));
}

/** Bubble height for N lines of text. */
export function bubbleHeight(lineCount: number): number {
  const lines = Math.max(1, lineCount);
  return BUBBLE_PAD_Y * 2 + (lines - 1) * LINE_HEIGHT + GLYPH_HEIGHT;
}

export function charAdvance(): number {
  return GLYPH_ADVANCE;
}

/** Priority for a bubble. Lower wins. Selected and hovered workers always keep their bubble. */
export const PRIORITY = {
  selected: 0,
  alert: 1,
  handoff: 1,
  waiting: 2,
  done: 2,
  working: 3,
  idle: 4,
} as const;

export interface BubbleInput {
  readonly id: string;
  /** The speaker's head position (top centre of the sprite). */
  readonly anchorX: number;
  readonly anchorY: number;
  readonly width: number;
  readonly height: number;
  readonly priority: number;
}

export interface BubbleRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly tailX: number;
  /** True for a bubble past the expanded limit: it shows as a dot until hovered. */
  readonly collapsed: boolean;
}

export interface BubbleLayout {
  readonly rects: readonly BubbleRect[];
  /** Pairs still overlapping after the relaxation budget. Zero in every normal layout; the tests assert it. */
  readonly unresolved: number;
}

const RELAX_PASSES = 12;
const PAD = 2;

/**
 * Lays out speech bubbles above their speakers. Steps: rank by priority, collapse anything past the limit, place each
 * bubble above its speaker and clamp it into the stage, then push apart vertically until nothing overlaps. Coordinates
 * are whole logical pixels.
 */
export function resolveBubbleLayout(inputs: readonly BubbleInput[]): BubbleLayout {
  const ranked = [...inputs].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const expanded = ranked.slice(0, BUBBLE_EXPANDED_LIMIT);
  const collapsedInputs = ranked.slice(BUBBLE_EXPANDED_LIMIT);

  type Box = { id: string; x: number; y: number; w: number; h: number; tailX: number; collapsed: boolean; anchorY: number };
  const boxes: Box[] = [];
  for (const input of expanded) {
    const w = input.width;
    const h = input.height;
    const inset = Math.min(6, Math.floor(w / 2));
    const x = clampRange(Math.round(input.anchorX - w / 2), STAGE_MARGIN, STAGE_WIDTH - STAGE_MARGIN - w);
    const y = clampRange(Math.round(input.anchorY - h - BUBBLE_TAIL_H - BUBBLE_GAP), STAGE_MARGIN, STAGE_HEIGHT - STAGE_MARGIN - h);
    boxes.push({ id: input.id, x, y, w, h, tailX: clampRange(Math.round(input.anchorX), x + inset, x + w - inset), collapsed: false, anchorY: input.anchorY });
  }
  for (const input of collapsedInputs) {
    const x = clampRange(Math.round(input.anchorX - COLLAPSED_W / 2), STAGE_MARGIN, STAGE_WIDTH - STAGE_MARGIN - COLLAPSED_W);
    const y = clampRange(Math.round(input.anchorY - COLLAPSED_H - 2), STAGE_MARGIN, STAGE_HEIGHT - STAGE_MARGIN - COLLAPSED_H);
    boxes.push({ id: input.id, x, y, w: COLLAPSED_W, h: COLLAPSED_H, tailX: x + COLLAPSED_W / 2, collapsed: true, anchorY: input.anchorY });
  }

  let unresolved = 0;
  for (let pass = 0; pass < RELAX_PASSES; pass += 1) {
    let moved = false;
    boxes.sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const upper = boxes[i];
        const lower = boxes[j];
        if (upper === undefined || lower === undefined) continue;
        const overlapX = upper.x < lower.x + lower.w + PAD && lower.x < upper.x + upper.w + PAD;
        const overlapY = upper.y < lower.y + lower.h + PAD && lower.y < upper.y + upper.h + PAD;
        if (!overlapX || !overlapY) continue;
        // Push the upper bubble up; if it hits the top margin, push the lower one down instead.
        const shift = upper.y + upper.h + PAD - lower.y;
        if (shift <= 0) continue;
        // Move the upper bubble up as far as the top margin allows, then push the lower one down for the rest.
        const upRoom = Math.max(0, upper.y - STAGE_MARGIN);
        const up = Math.min(shift, upRoom);
        upper.y -= up;
        const downNeed = shift - up;
        if (downNeed > 0) {
          const downRoom = Math.max(0, STAGE_HEIGHT - STAGE_MARGIN - (lower.y + lower.h));
          lower.y += Math.min(downNeed, downRoom);
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a === undefined || b === undefined) continue;
      const ox = a.x < b.x + b.w && b.x < a.x + a.w;
      const oy = a.y < b.y + b.h && b.y < a.y + a.h;
      if (ox && oy) unresolved += 1;
    }
  }
  const rects: BubbleRect[] = boxes.map((box) => ({
    id: box.id,
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: box.w,
    h: box.h,
    tailX: Math.round(box.tailX),
    collapsed: box.collapsed,
  }));
  return { rects, unresolved };
}

function clampRange(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

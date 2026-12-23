/**
 * The text of the files the owner attached. It is kept with the project and travels with every chat, discovery and
 * design call, with anything that looks like a secret removed.
 */
import { createLocalSecretRedactor } from "@ef-harness/worker-loop";

export const META_ATTACHED_FILES = "owner_attached_files";
/** The files kept whole for the reading step and the design. The shorter copy above travels with every chat call. */
export const META_ATTACHED_FILES_FULL = "owner_attached_files_full";
export const FULL_LIMITS = { perFile: 60_000, kept: 100_000 } as const;
const LIMITS = { perFile: 12_000, kept: 30_000 } as const;

export interface AttachedText {
  readonly fileName: string;
  /** What could be read out of the file, or why it could not be. */
  readonly text: string;
}

/** The kept text after adding these files. A file attached again replaces its earlier copy; the newest are kept. */
export function keepAttachedFiles(
  stored: string | null | undefined,
  files: readonly AttachedText[],
  limits: { readonly perFile: number; readonly kept: number } = LIMITS,
): string {
  const redactor = createLocalSecretRedactor();
  const heading = (name: string): string => `=== File: ${name.replace(/[\r\n]+/g, " ")} ===`;
  const added = files.map((file) => {
    const body = redactor.redact(file.text.trim());
    const cut = body.length > limits.perFile ? `${body.slice(0, limits.perFile)}\n[The rest of this file was too long to include.]` : body;
    return { head: heading(file.fileName), block: `${heading(file.fileName)}\n${cut}` };
  });
  const earlier = (stored ?? "")
    .split(/(?=^=== File: )/m)
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !added.some((file) => block.startsWith(file.head)));
  return [...earlier, ...added.map((file) => file.block)].join("\n\n").slice(-limits.kept);
}

import { dictationPillView, type DictationState } from "./dictation.js";

/**
 * The composer's dictation chip as the person sees it. Dictation depends on the host's speech service and on the
 * microphone permission. When either is missing, that is a setting to turn on, not an error to show in red, so every
 * unavailable state reads as a neutral "Dictation off" whose tooltip says how to turn it on. The state itself is kept
 * as the controller reports it; only the chip changes. A click tries again.
 */

export const DICTATION_OFF_LABEL = "Dictation off";

export const DICTATION_HOW_TO_ENABLE =
  "To turn dictation on: allow the microphone for EF Harness (Windows Settings, Privacy & security, Microphone) and make sure this computer is online. Click to try again. You can always type instead.";

export interface DictationChip {
  readonly label: string;
  readonly title: string;
  readonly tone?: "danger";
  readonly listening: boolean;
}

/** The chip for the current state, or null when the host has no speech API (the chip is then not shown). */
export function dictationStatusView(state: DictationState, supported: boolean): DictationChip | null {
  if (!supported) return null;
  if (state.kind === "blocked" || state.kind === "failed") {
    return { label: DICTATION_OFF_LABEL, title: `${state.message} ${DICTATION_HOW_TO_ENABLE}`, listening: false };
  }
  return dictationPillView(state, supported);
}

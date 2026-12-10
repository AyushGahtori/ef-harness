/**
 * Dictation into OpenCode's composer (P1.3). The platform speech API (`SpeechRecognition`, or its WebKit name in
 * Chromium and Electron) writes final phrases at the composer's cursor. It never sends: the person reads the text and
 * presses send. A second click stops it, and so does a stretch of silence.
 */

export const SILENCE_MS = 6_000;

export const BLOCKED_MESSAGE = "Microphone permission was denied. Allow the microphone for EF Harness, then try again.";
export const NETWORK_MESSAGE = "Dictation could not reach the speech service. Type instead.";

export interface SpeechResultItemLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}

export interface SpeechResultEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechResultItemLike>;
}

/** The part of `SpeechRecognition` this controller uses. */
export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export type SpeechRecognitionFactory = () => SpeechRecognitionLike;

/** The recognition constructor the host offers, or null when the host has none (the dictation button is then hidden). */
export function speechRecognitionFactory(globals: {
  readonly SpeechRecognition?: unknown;
  readonly webkitSpeechRecognition?: unknown;
}): SpeechRecognitionFactory | null {
  const ctor = globals.SpeechRecognition ?? globals.webkitSpeechRecognition;
  if (typeof ctor !== "function") return null;
  const Recognition = ctor as new () => SpeechRecognitionLike;
  return () => new Recognition();
}

export type DictationState =
  | { readonly kind: "idle" }
  | { readonly kind: "listening" }
  | { readonly kind: "blocked"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

export interface DictationPorts {
  /** Null when the host has no speech API. */
  readonly create: SpeechRecognitionFactory | null;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly silenceMs?: number;
}

export class DictationController {
  private recognition: SpeechRecognitionLike | null = null;
  private sink: ((text: string) => void) | null = null;
  private silenceTimer: unknown = null;
  private value: DictationState = { kind: "idle" };
  private readonly listeners = new Set<() => void>();

  constructor(private readonly ports: DictationPorts) {}

  supported(): boolean {
    return this.ports.create !== null;
  }

  state(): DictationState {
    return this.value;
  }

  /** The button: a first click starts into `sink`; a click while listening stops. */
  toggle(sink: (text: string) => void): void {
    if (this.value.kind === "listening") this.stop();
    else this.start(sink);
  }

  start(sink: (text: string) => void): void {
    const create = this.ports.create;
    if (create === null) return;
    this.sink = sink;
    let recognition: SpeechRecognitionLike;
    try {
      recognition = create();
    } catch {
      this.set({ kind: "failed", message: "Dictation is not available in this window." });
      return;
    }
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event) => this.onResult(recognition, event);
    recognition.onerror = (event) => this.onError(recognition, event.error);
    recognition.onend = () => this.onEnd(recognition);
    this.recognition = recognition;
    try {
      recognition.start();
    } catch {
      this.recognition = null;
      this.set({ kind: "failed", message: "Dictation could not start. Try again." });
      return;
    }
    this.set({ kind: "listening" });
    this.armSilence();
  }

  /** Stops listening. Text already recognised stays in the draft; nothing is sent. */
  stop(): void {
    const recognition = this.recognition;
    this.recognition = null;
    this.clearSilence();
    if (recognition !== null) {
      try {
        recognition.stop();
      } catch {
        // A recogniser that already ended refuses to stop; the state below is still right.
      }
    }
    if (this.value.kind === "listening") this.set({ kind: "idle" });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private onResult(recognition: SpeechRecognitionLike, event: SpeechResultEventLike): void {
    if (this.recognition !== recognition) return;
    this.armSilence();
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const item = event.results[index];
      if (!item || !item.isFinal) continue;
      const text = item[0].transcript.trim();
      if (text.length > 0) this.sink?.(`${text} `);
    }
  }

  private onError(recognition: SpeechRecognitionLike, error: string): void {
    if (this.recognition !== recognition) return;
    if (error === "no-speech" || error === "aborted") return;
    this.recognition = null;
    this.clearSilence();
    if (error === "not-allowed" || error === "service-not-allowed") {
      this.set({ kind: "blocked", message: BLOCKED_MESSAGE });
      return;
    }
    if (error === "network") {
      this.set({ kind: "failed", message: NETWORK_MESSAGE });
      return;
    }
    this.set({ kind: "failed", message: `Dictation stopped (${error}).` });
  }

  private onEnd(recognition: SpeechRecognitionLike): void {
    if (this.recognition !== recognition) return;
    this.recognition = null;
    this.clearSilence();
    if (this.value.kind === "listening") this.set({ kind: "idle" });
  }

  private armSilence(): void {
    this.clearSilence();
    this.silenceTimer = this.ports.setTimer(() => this.stop(), this.ports.silenceMs ?? SILENCE_MS);
  }

  private clearSilence(): void {
    if (this.silenceTimer === null) return;
    this.ports.clearTimer(this.silenceTimer);
    this.silenceTimer = null;
  }

  private set(next: DictationState): void {
    this.value = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** The dictation button's text and state, or null when the host has no speech API (the button is then not shown). */
export function dictationPillView(state: DictationState, supported: boolean): {
  readonly label: string;
  readonly title: string;
  readonly tone?: "danger";
  readonly listening: boolean;
} | null {
  if (!supported) return null;
  if (state.kind === "listening") {
    return { label: "Listening… click to stop", title: "Dictating into the message. Click to stop; nothing is sent.", listening: true };
  }
  if (state.kind === "blocked") return { label: "Mic blocked", title: state.message, tone: "danger", listening: false };
  if (state.kind === "failed") return { label: "Dictation failed", title: state.message, tone: "danger", listening: false };
  return { label: "Dictate", title: "Dictate into the message. Words are inserted at the cursor; nothing is sent.", listening: false };
}

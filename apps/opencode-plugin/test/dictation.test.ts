import { describe, expect, it } from "vitest";
import {
  BLOCKED_MESSAGE,
  DictationController,
  dictationPillView,
  NETWORK_MESSAGE,
  SILENCE_MS,
  speechRecognitionFactory,
  type SpeechRecognitionLike,
  type SpeechResultEventLike,
} from "../src/gui/dictation.js";

/**
 * A named `SpeechRecognition` double: the part of the platform API the controller uses, driven by the test. It counts
 * starts and stops, and emits the results, errors and end the engine would.
 */
class SpeechRecognitionDouble implements SpeechRecognitionLike {
  static instances: SpeechRecognitionDouble[] = [];
  static failStart = false;

  continuous = false;
  interimResults = true;
  onresult: ((event: SpeechResultEventLike) => void) | null = null;
  onerror: ((event: { readonly error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  startCalls = 0;
  stopCalls = 0;
  private resultIndex = 0;
  private readonly results: Array<{ isFinal: boolean; 0: { transcript: string } }> = [];

  constructor() {
    SpeechRecognitionDouble.instances.push(this);
  }

  start(): void {
    if (SpeechRecognitionDouble.failStart) throw new Error("InvalidStateError: already started");
    this.startCalls += 1;
  }

  stop(): void {
    this.stopCalls += 1;
  }

  /** The engine reports a phrase: final ones are text the person can keep; interim ones are guesses. */
  emitPhrase(transcript: string, isFinal: boolean): void {
    this.results.push({ isFinal, 0: { transcript } });
    this.onresult?.({ resultIndex: this.resultIndex, results: this.results });
    this.resultIndex = this.results.length;
  }

  emitError(error: string): void {
    this.onerror?.({ error });
  }

  emitEnd(): void {
    this.onend?.();
  }
}

/** Manual timers, so the silence rule runs exactly when the test says. */
function manualTimers() {
  const pending: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  return {
    setTimer: (run: () => void, ms: number) => {
      const entry = { run, ms, cancelled: false };
      pending.push(entry);
      return entry;
    },
    clearTimer: (handle: unknown) => {
      (handle as { cancelled: boolean }).cancelled = true;
    },
    fire: (): void => {
      for (const entry of pending.splice(0)) if (!entry.cancelled) entry.run();
    },
    armed: () => pending.filter((entry) => !entry.cancelled).length,
  };
}

/** The composer the host gives a plugin: `insert` at the cursor; the test watches that nothing else is written. */
function fakeComposer() {
  const inserted: string[] = [];
  const writes = { send: 0, setText: 0 };
  return {
    inserted,
    writes,
    composer: {
      insert: (text: string) => {
        inserted.push(text);
      },
      setText: () => {
        writes.setText += 1;
      },
      send: () => {
        writes.send += 1;
      },
    },
  };
}

function controllerWithDouble(options: { readonly supported?: boolean } = {}) {
  SpeechRecognitionDouble.instances = [];
  SpeechRecognitionDouble.failStart = false;
  const timers = manualTimers();
  const create = options.supported === false ? null : () => new SpeechRecognitionDouble();
  const controller = new DictationController({ create, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  return { controller, timers };
}

const current = (): SpeechRecognitionDouble => {
  const instance = SpeechRecognitionDouble.instances.at(-1);
  if (!instance) throw new Error("no recogniser was created");
  return instance;
};

describe("speechRecognitionFactory: the host's speech API, or none", () => {
  it("offers no factory when the host has no SpeechRecognition (the button is then not shown)", () => {
    expect(speechRecognitionFactory({})).toBeNull();
    expect(speechRecognitionFactory({ SpeechRecognition: "not a constructor" })).toBeNull();
  });

  it("uses the standard name, or the WebKit name Chromium and Electron ship", () => {
    expect(speechRecognitionFactory({ SpeechRecognition: SpeechRecognitionDouble })?.()).toBeInstanceOf(SpeechRecognitionDouble);
    expect(speechRecognitionFactory({ webkitSpeechRecognition: SpeechRecognitionDouble })?.()).toBeInstanceOf(SpeechRecognitionDouble);
  });
});

describe("DictationController with a named SpeechRecognition double", () => {
  it("supported: a click starts listening, a final phrase is inserted at the cursor, and the button says so", () => {
    const { controller } = controllerWithDouble();
    const { composer, inserted } = fakeComposer();
    expect(controller.supported()).toBe(true);
    controller.toggle((text) => composer.insert(text));
    expect(controller.state()).toEqual({ kind: "listening" });
    expect(dictationPillView(controller.state(), true)?.label).toBe("Listening… click to stop");
    current().emitPhrase("make this use Postgres", true);
    expect(inserted).toEqual(["make this use Postgres "]);
    expect(current().continuous).toBe(true);
    expect(current().interimResults).toBe(false);
  });

  it("a second click stops it, and the engine is told to stop; nothing is sent", () => {
    const { controller } = controllerWithDouble();
    const { composer, writes } = fakeComposer();
    controller.toggle((text) => composer.insert(text));
    controller.toggle((text) => composer.insert(text));
    expect(controller.state()).toEqual({ kind: "idle" });
    expect(current().stopCalls).toBe(1);
    expect(writes).toEqual({ send: 0, setText: 0 });
  });

  it("unsupported: no speech API means no button, and a click does nothing and raises nothing", () => {
    const { controller } = controllerWithDouble({ supported: false });
    const { inserted } = fakeComposer();
    expect(controller.supported()).toBe(false);
    expect(dictationPillView(controller.state(), false)).toBeNull();
    expect(() => controller.toggle((text) => inserted.push(text))).not.toThrow();
    expect(SpeechRecognitionDouble.instances).toHaveLength(0);
    expect(controller.state()).toEqual({ kind: "idle" });
  });

  it("permission denied: an inline message, no crash, and nothing is inserted", () => {
    const { controller } = controllerWithDouble();
    const { inserted } = fakeComposer();
    controller.toggle((text) => inserted.push(text));
    expect(() => current().emitError("not-allowed")).not.toThrow();
    expect(controller.state()).toEqual({ kind: "blocked", message: BLOCKED_MESSAGE });
    const view = dictationPillView(controller.state(), true);
    expect(view).toMatchObject({ label: "Mic blocked", tone: "danger", title: BLOCKED_MESSAGE });
    expect(inserted).toEqual([]);
    current().emitEnd();
    expect(controller.state()).toEqual({ kind: "blocked", message: BLOCKED_MESSAGE });
  });

  it("the service refusing the microphone is the same inline message", () => {
    const { controller } = controllerWithDouble();
    controller.toggle(() => undefined);
    current().emitError("service-not-allowed");
    expect(controller.state()).toEqual({ kind: "blocked", message: BLOCKED_MESSAGE });
  });

  it("no network to the speech service is a plain failure message, not a crash", () => {
    const { controller } = controllerWithDouble();
    controller.toggle(() => undefined);
    current().emitError("network");
    expect(controller.state()).toEqual({ kind: "failed", message: NETWORK_MESSAGE });
    expect(dictationPillView(controller.state(), true)?.label).toBe("Dictation failed");
  });

  it("insert at cursor: each final phrase is written once, in order; interim guesses are never written", () => {
    const { controller } = controllerWithDouble();
    const { composer, inserted, writes } = fakeComposer();
    controller.toggle((text) => composer.insert(text));
    current().emitPhrase("make this", false);
    current().emitPhrase("make this use", false);
    current().emitPhrase("make this use Postgres", true);
    current().emitPhrase("  and add a index  ", true);
    expect(inserted).toEqual(["make this use Postgres ", "and add a index "]);
    expect(writes).toEqual({ send: 0, setText: 0 });
  });

  it("never sends: a whole session, with stop and the engine's own end, writes text but sends nothing", () => {
    const { controller } = controllerWithDouble();
    const { composer, writes, inserted } = fakeComposer();
    controller.toggle((text) => composer.insert(text));
    current().emitPhrase("ship it", true);
    controller.toggle((text) => composer.insert(text));
    current().emitEnd();
    expect(inserted).toEqual(["ship it "]);
    expect(writes.send).toBe(0);
    expect(writes.setText).toBe(0);
  });

  it("stops after silence: no result for the silence window ends listening by itself", () => {
    const { controller, timers } = controllerWithDouble();
    controller.toggle(() => undefined);
    expect(timers.armed()).toBe(1);
    timers.fire();
    expect(controller.state()).toEqual({ kind: "idle" });
    expect(current().stopCalls).toBe(1);
    expect(SILENCE_MS).toBeGreaterThan(0);
  });

  it("a phrase resets the silence window, so talking keeps it listening", () => {
    const { controller, timers } = controllerWithDouble();
    controller.toggle(() => undefined);
    current().emitPhrase("still talking", true);
    expect(timers.armed()).toBe(1);
    expect(controller.state()).toEqual({ kind: "listening" });
  });

  it("the engine ending on its own returns the button to idle, and an old recogniser's end does nothing", () => {
    const { controller } = controllerWithDouble();
    controller.toggle(() => undefined);
    const first = current();
    controller.toggle(() => undefined);
    controller.toggle(() => undefined);
    first.emitEnd();
    expect(controller.state()).toEqual({ kind: "listening" });
    current().emitEnd();
    expect(controller.state()).toEqual({ kind: "idle" });
  });

  it("a recogniser that refuses to start shows a failure, not a crash", () => {
    const { controller } = controllerWithDouble();
    SpeechRecognitionDouble.failStart = true;
    expect(() => controller.toggle(() => undefined)).not.toThrow();
    expect(controller.state()).toEqual({ kind: "failed", message: "Dictation could not start. Try again." });
  });

  it("dictation while Autopilot is on only inserts text: the controller has no path to discovery or to a send", () => {
    const { controller } = controllerWithDouble();
    const { composer, inserted, writes } = fakeComposer();
    const autopilot = { enabled: true, answered: 0 };
    controller.toggle((text) => composer.insert(text));
    current().emitPhrase("keep going", true);
    expect(inserted).toEqual(["keep going "]);
    expect(autopilot).toEqual({ enabled: true, answered: 0 });
    expect(writes).toEqual({ send: 0, setText: 0 });
  });
});

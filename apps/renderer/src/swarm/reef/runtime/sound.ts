/**
 * Optional Reef sound (spec §8). Off by default. Every tone is generated with WebAudio, so there are no audio files to
 * ship. The tone table is pure data; only `play` touches the audio context, and it does nothing while disabled.
 */
export type SoundCue = "handoff" | "phaseDone" | "error";

export interface Tone {
  readonly freqHz: number;
  readonly durationMs: number;
  readonly startMs: number;
  readonly type: OscillatorType;
  readonly gain: number;
}

/** Soft pop on hand-off, chime on phase done, low bloop on error. */
export const TONES: Readonly<Record<SoundCue, readonly Tone[]>> = {
  handoff: [{ freqHz: 660, durationMs: 90, startMs: 0, type: "sine", gain: 0.05 }],
  phaseDone: [
    { freqHz: 880, durationMs: 120, startMs: 0, type: "triangle", gain: 0.05 },
    { freqHz: 1320, durationMs: 180, startMs: 110, type: "triangle", gain: 0.04 },
  ],
  error: [{ freqHz: 180, durationMs: 220, startMs: 0, type: "sine", gain: 0.07 }],
};

export type AudioContextFactory = () => AudioContext;

export class ReefSound {
  private enabled: boolean;
  private context: AudioContext | null = null;

  constructor(
    enabled: boolean = false,
    private readonly createContext: AudioContextFactory = () => new AudioContext(),
  ) {
    this.enabled = enabled;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  /** Schedules the cue's tones. Returns false (and touches no audio API) while disabled. */
  play(cue: SoundCue): boolean {
    if (!this.enabled) return false;
    this.context ??= this.createContext();
    const ctx = this.context;
    const now = ctx.currentTime;
    for (const tone of TONES[cue]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = tone.type;
      osc.frequency.value = tone.freqHz;
      gain.gain.value = tone.gain;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.startMs / 1000);
      osc.stop(now + (tone.startMs + tone.durationMs) / 1000);
    }
    return true;
  }

  dispose(): void {
    void this.context?.close();
    this.context = null;
  }
}

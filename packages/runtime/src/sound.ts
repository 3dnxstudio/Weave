/** A tone gliding from a frequency to another, in Hz and seconds. */
type Tone = { from: number; to: number; at: number; length: number; level: number };
/** A puff of filtered noise: it gives the brightness, which a pure high tone would make cheap. */
type Puff = { around: number; at: number; length: number; level: number };

/**
 * Sounds of `sound("...")`. Small speakers play almost nothing under 200 Hz, so their body is between 300 Hz
 * and 1 kHz. Keep in sync with `SOUNDS` in `@weave/compiler` (checked by `game.test.ts`).
 */
const SOUNDS: Record<string, { tones: Tone[]; puffs: Puff[] }> = {
  pickup: {
    tones: [
      { from: 350, to: 520, at: 0, length: 0.09, level: 0.7 },
      { from: 520, to: 700, at: 0.06, length: 0.16, level: 0.8 }
    ],
    puffs: [{ around: 3200, at: 0, length: 0.05, level: 0.35 }]
  },
  start: {
    tones: [
      { from: 330, to: 330, at: 0, length: 0.14, level: 0.7 },
      { from: 440, to: 440, at: 0.13, length: 0.14, level: 0.7 },
      { from: 660, to: 660, at: 0.26, length: 0.32, level: 0.8 }
    ],
    puffs: [{ around: 2600, at: 0.26, length: 0.12, level: 0.25 }]
  },
  end: {
    tones: [
      { from: 520, to: 500, at: 0, length: 0.2, level: 0.7 },
      { from: 390, to: 370, at: 0.18, length: 0.2, level: 0.7 },
      { from: 310, to: 260, at: 0.36, length: 0.45, level: 0.9 }
    ],
    puffs: [{ around: 1400, at: 0.36, length: 0.2, level: 0.25 }]
  }
};

export const SOUND_NAMES: readonly string[] = Object.keys(SOUNDS);

/** Rises at once, then fades away. */
function envelope(context: BaseAudioContext, start: number, { length, level }: { length: number; level: number }): GainNode {
  const gain = context.createGain();
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(level, start + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.001, start + length);
  return gain;
}

/** Prepares a sound in a context. Returns false if there is none of this name. */
export function scheduleSound(context: BaseAudioContext, name: string): boolean {
  const sound = Object.hasOwn(SOUNDS, name) ? SOUNDS[name] : undefined;
  if (!sound) return false;
  const output = context.createGain();
  output.gain.value = 0.22;
  output.connect(context.destination);

  for (const tone of sound.tones) {
    const start = context.currentTime + tone.at;
    const oscillator = context.createOscillator();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(tone.from, start);
    oscillator.frequency.exponentialRampToValueAtTime(tone.to, start + tone.length);
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 2400;
    oscillator.connect(filter).connect(envelope(context, start, tone)).connect(output);
    oscillator.start(start);
    oscillator.stop(start + tone.length + 0.02);
  }
  for (const puff of sound.puffs) {
    const start = context.currentTime + puff.at;
    const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * puff.length), context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    const noise = context.createBufferSource();
    noise.buffer = buffer;
    const filter = context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = puff.around;
    filter.Q.value = 0.8;
    noise.connect(filter).connect(envelope(context, start, puff)).connect(output);
    noise.start(start);
  }
  return true;
}

let context: AudioContext | undefined;

/** Plays a sound on this device only. Browsers keep silent until the user has clicked or pressed a key. */
export function playSound(name: unknown): void {
  if (typeof AudioContext === "undefined") return;
  context ??= new AudioContext();
  if (context.state === "suspended") void context.resume();
  scheduleSound(context, String(name));
}

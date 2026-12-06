/**
 * Completion sound ([ADR](../../../docs/arc42/adr/ADR-20261206-completion-sound.md)):
 * a short bell synthesised with Web Audio, so there is no audio file and no request.
 */

/** Tone partials: frequency (Hz), peak gain, decay (s). C6 with a faint octave. */
const PARTIALS: readonly (readonly [number, number, number])[] = [
  [1046.5, 0.35, 1.2],
  [2093, 0.06, 0.5],
];

let context: AudioContext | null = null;

/**
 * Plays the bell. One context is reused; a browser that holds it suspended
 * (autoplay policy, no user activation) stays silent: that is the browser's
 * decision, not an error.
 */
export function playCompletionSound(): void {
  context ??= new AudioContext();
  const audio = context;
  if (audio.state === "suspended") void audio.resume();
  const start = audio.currentTime + 0.01;
  for (const [frequency, peak, decay] of PARTIALS) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + decay + 0.05);
  }
}

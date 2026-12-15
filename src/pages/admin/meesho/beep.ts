/**
 * Scanner sounds, made on the spot (no file to load): two high notes for a
 * parcel that was read, a rising pair once it is saved, a low buzz when it
 * needs a look. Phones only allow sound after a tap, so arm() runs on one.
 */
let ctx: AudioContext | null = null;
export function arm() {
  try {
    ctx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state !== "running") void ctx.resume();
  } catch { /* no sound on this device */ }
}
const TUNES = { read: [[1760, 0, 0.12], [1760, 0.16, 0.12]], saved: [[1175, 0, 0.12], [1760, 0.13, 0.22]], bad: [[220, 0, 0.45]] } as const;
export function beep(kind: keyof typeof TUNES) {
  arm();
  navigator.vibrate?.(kind === "bad" ? [120, 80, 120] : 80);
  if (!ctx) return;
  for (const [hz, at, len] of TUNES[kind]) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.type = "square"; o.frequency.value = hz;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + len);
  }
}

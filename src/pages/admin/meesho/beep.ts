/**
 * What a scan did, in sound, colour and vibration, so the person scanning
 * needn't read the screen: green and two high notes when a parcel is read, a
 * rising pair once it is saved, red and a low buzz when it needs a look.
 * Phones allow sound only after a tap, so arm() runs on one.
 */
let ctx: AudioContext | null = null;
export function arm() {
  try {
    ctx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state !== "running") void ctx.resume();
  } catch { /* no sound on this device */ }
}
const TUNES = { tick: [[1320, 0, 0.07]], read: [[1760, 0, 0.12], [1760, 0.16, 0.12]], saved: [[1175, 0, 0.12], [1760, 0.13, 0.22]], bad: [[220, 0, 0.45]] } as const;
export type Signal = keyof typeof TUNES;

function flash(kind: Signal) {
  const d = document.createElement("div");
  d.style.cssText = `position:fixed;inset:0;z-index:9999;pointer-events:none;background:${kind === "bad" ? "#dc2626" : "#16a34a"}`;
  document.body.append(d);
  const done = () => d.remove();
  d.animate([{ opacity: 0.75 }, { opacity: 0.75, offset: 0.35 }, { opacity: 0 }], { duration: kind === "bad" ? 900 : 550, easing: "ease-out" }).finished.then(done, done);
}

/** The camera or scanner has the code: at once, before anything is known about it. */
export function signal(kind: Signal) {
  arm();
  if (kind !== "tick") flash(kind);
  navigator.vibrate?.(kind === "bad" ? [150, 80, 150] : kind === "tick" ? 30 : 80);
  if (!ctx) return;
  for (const [hz, at, len] of TUNES[kind]) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.type = "square"; o.frequency.value = hz;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + len);
  }
}

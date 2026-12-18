// Writes assets/prompt.wav, the sound a prompt from outside the app plays: two soft wooden taps on one note ("knock").
// Generated here so the app owns it. Run: bun scripts/makeSound.ts
import { join } from "node:path";

const RATE = 44100;
const SECONDS = 0.45;
/** Marimba-like partials: [frequency multiple, amplitude]. */
const PARTIALS = [
  [1, 1],
  [3.9, 0.18],
  [9.2, 0.04],
] as const;
const TAPS = [
  { f: 880, at: 0, decay: 0.06 },
  { f: 880, at: 0.13, decay: 0.09 },
];

const out = new Float32Array(Math.ceil(SECONDS * RATE));
for (const tap of TAPS) {
  for (let i = Math.floor(tap.at * RATE); i < out.length; i++) {
    const t = i / RATE - tap.at;
    const env = Math.min(1, t / 0.004) * Math.exp(-t / tap.decay);
    let v = 0;
    for (const [mult, amp] of PARTIALS) v += amp * Math.sin(2 * Math.PI * tap.f * mult * t) * Math.exp(-t * (mult - 1) * 4);
    out[i]! += env * v;
  }
}
const max = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const fade = Math.floor(0.01 * RATE);
for (let i = 0; i < out.length; i++) out[i] = (out[i]! / max) * 0.5 * Math.min(1, (out.length - 1 - i) / fade);

const view = new DataView(new ArrayBuffer(44 + out.length * 2));
const text = (o: number, s: string) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
text(0, "RIFF");
view.setUint32(4, 36 + out.length * 2, true);
text(8, "WAVEfmt ");
view.setUint32(16, 16, true);
view.setUint16(20, 1, true);
view.setUint16(22, 1, true);
view.setUint32(24, RATE, true);
view.setUint32(28, RATE * 2, true);
view.setUint16(32, 2, true);
view.setUint16(34, 16, true);
text(36, "data");
view.setUint32(40, out.length * 2, true);
out.forEach((s, i) => view.setInt16(44 + i * 2, Math.round(s * 32767), true));
await Bun.write(join(import.meta.dir, "..", "assets", "prompt.wav"), new Uint8Array(view.buffer));

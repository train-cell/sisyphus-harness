/** A recording as a WAV file with one channel of 16 bits, which the voice program reads without any other program. */

/** Speech needs no more. A phone records with 44,100 or 48,000 samples a second, and so much would be three times the way over the air. */
const ENOUGH_RATE = 16_000;
const HEAD_BYTES = 44;

/** Fewer samples: each new one is the mean of the ones that it stands for, so nothing is made up. */
function fewer(samples: Float32Array, factor: number): Float32Array {
  if (factor === 1) return samples;
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let at = 0; at < out.length; at += 1) {
    let sum = 0;
    for (let near = 0; near < factor; near += 1) sum += samples[at * factor + near] ?? 0;
    out[at] = sum / factor;
  }
  return out;
}

export function wavOf(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const factor = Math.max(1, Math.floor(rate / ENOUGH_RATE));
  const sound = fewer(samples, factor);
  const speed = Math.round(rate / factor);
  const bytes = new Uint8Array(HEAD_BYTES + sound.length * 2);
  const view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => {
    for (let near = 0; near < text.length; near += 1)
      view.setUint8(at + near, text.charCodeAt(near));
  };
  word(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, speed, true);
  view.setUint32(28, speed * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, sound.length * 2, true);
  for (let at = 0; at < sound.length; at += 1) {
    const loud = Math.max(-1, Math.min(1, sound[at] ?? 0));
    view.setInt16(HEAD_BYTES + at * 2, Math.round(loud * 32_767), true);
  }
  return bytes;
}

/** The bytes as text for the body of a request. In pieces, because a call takes only so many arguments. */
export function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8_192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8_192));
  return btoa(text);
}

/**
 * A picture as a model gets it: PNG or JPEG, made anew from its points, so nothing goes along that nobody sees in it. The longer side has
 * 1,568 points at most, because the services make larger ones smaller themselves, and a request has only so much room.
 */
import { isJpeg, readJpeg, writeJpeg } from "./jpeg.ts";
import { fitted, PictureFault, type Pixels } from "./pixels.ts";
import { isPng, readPng, writePng } from "./png.ts";

export const LONGEST_SIDE = 1_568;
/** The most that one picture may weigh in a request, before it is written in letters. */
export const MOST_PREPARED_BYTES = 600_000;
/** Each step is tried when the one before it is too heavy. */
const SIDES = [LONGEST_SIDE, 1_024, 640, 320];

export interface Prepared {
  readonly bytes: Buffer;
  readonly mimeType: "image/png" | "image/jpeg";
  readonly width: number;
  readonly height: number;
  /** Before it was made smaller. */
  readonly was: { readonly width: number; readonly height: number };
}

export function prepared(bytes: Buffer): Prepared {
  const whole = read(bytes);
  const was = { width: whole.width, height: whole.height };
  for (const side of SIDES) {
    const now = fitted(whole, side);
    const size = { width: now.width, height: now.height, was };
    // Letters and lines stay sharp in a PNG. A photo is much smaller as a JPEG.
    const png = writePng(now);
    if (png.length <= MOST_PREPARED_BYTES) return { bytes: png, mimeType: "image/png", ...size };
    const jpeg = writeJpeg(now);
    if (jpeg.length <= MOST_PREPARED_BYTES) return { bytes: jpeg, mimeType: "image/jpeg", ...size };
  }
  throw new PictureFault("it stays too large, however small it is made");
}

export function read(bytes: Buffer): Pixels {
  if (isPng(bytes)) return readPng(bytes);
  if (isJpeg(bytes)) return readJpeg(bytes);
  throw new PictureFault("it is no PNG and no JPEG");
}

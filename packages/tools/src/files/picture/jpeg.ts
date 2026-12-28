/** JPEG, by a decoder that is only JavaScript. What a camera writes beside the points, as the place and the time, is not taken along. */
import jpeg from "jpeg-js";
import { MOST_POINTS, mustBeSane, onPaper, PictureFault, type Pixels, turned } from "./pixels.ts";

/** What the decoder may use for a picture with the most points. */
const MOST_MEMORY_MB = 1_024;
const QUALITY = 85;

export const isJpeg = (bytes: Buffer): boolean =>
  bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

export function readJpeg(bytes: Buffer): Pixels {
  const told = partsOf(bytes);
  if (told.size === null) throw new PictureFault("it is a damaged JPEG");
  mustBeSane(...told.size);
  try {
    const { width, height, data } = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: false,
      maxResolutionInMP: MOST_POINTS / 1_000_000,
      maxMemoryUsageInMB: MOST_MEMORY_MB,
    });
    return turned({ width, height, data }, told.orientation);
  } catch {
    throw new PictureFault("it is a damaged JPEG, or of a kind that nobody reads here");
  }
}

export const writeJpeg = (from: Pixels): Buffer => {
  const { width, height, data } = onPaper(from);
  return Buffer.from(jpeg.encode({ width, height, data }, QUALITY).data);
};

/** What stands before the points: how large the picture is, and how it is turned. */
function partsOf(bytes: Buffer): { size: readonly [number, number] | null; orientation: number } {
  let orientation = 1;
  for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff; ) {
    const kind = bytes[at + 1] ?? 0;
    const length = bytes.readUInt16BE(at + 2);
    const isFrame = kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind);
    if (isFrame)
      return { size: [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)], orientation };
    if (kind === 0xda || length < 2) break;
    if (kind === 0xe1)
      orientation = orientationIn(bytes.subarray(at + 4, at + 2 + length)) ?? orientation;
    at += 2 + length;
  }
  return { size: null, orientation };
}

const EXIF = "Exif\0\0";
const ORIENTATION = 0x0112;

function orientationIn(part: Buffer): number | null {
  if (part.length < 14 || part.toString("latin1", 0, 6) !== EXIF) return null;
  const tiff = part.subarray(6);
  const isLittle = tiff.toString("latin1", 0, 2) === "II";
  const two = (at: number) => (isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const first = isLittle ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (first + 2 > tiff.length) return null;
  for (let nth = 0; nth < two(first); nth += 1) {
    const at = first + 2 + nth * 12;
    if (at + 10 > tiff.length) return null;
    if (two(at) === ORIENTATION) return two(at + 8);
  }
  return null;
}

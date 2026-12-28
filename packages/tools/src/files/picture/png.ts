/** PNG, read and written with nothing but zlib. Only the points are taken: no text, place, time or program that stands beside them. */
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { isSolid, mustBeSane, PictureFault, type Pixels } from "./pixels.ts";

const SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const isPng = (bytes: Buffer): boolean => bytes.subarray(0, 8).equals(SIGN);

interface Head {
  readonly width: number;
  readonly height: number;
  /** Bits for one value. */
  readonly depth: number;
  /** 0 gray, 2 color, 3 from a list, 4 gray and glass, 6 color and glass. */
  readonly color: number;
  readonly isInterlaced: boolean;
}

const VALUES: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  ...{ 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] },
};
/** Where the seven passes of an interlaced picture begin, and how far their points are from each other. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
const WHOLE = [[0, 0, 1, 1]] as const;

export function readPng(bytes: Buffer): Pixels {
  let head: Head | null = null;
  let list: Buffer = Buffer.alloc(0);
  let glass: Buffer = Buffer.alloc(0);
  const packed: Buffer[] = [];
  for (const { kind, data } of chunksOf(bytes)) {
    if (kind === "IHDR") head = headOf(data);
    else if (kind === "PLTE") list = data;
    else if (kind === "tRNS") glass = data;
    else if (kind === "IDAT") packed.push(data);
  }
  if (head === null || packed.length === 0) throw new PictureFault("it is a damaged PNG");
  const bits = head.depth * (VALUES[head.color] ?? 0);
  const passes = head.isInterlaced ? PASSES : WHOLE;
  const sizes = passes.map(([left, top, across, down]) => {
    const width = Math.max(0, Math.ceil(((head?.width ?? 0) - left) / across));
    return { width, height: width === 0 ? 0 : Math.ceil(((head?.height ?? 0) - top) / down) };
  });
  const lineOf = (width: number) => 1 + Math.ceil((width * bits) / 8);
  const length = sizes.reduce(
    (all, { width, height }) => all + Math.max(0, height) * lineOf(width),
    0,
  );
  const lines = unpacked(Buffer.concat(packed), length);
  const done = new Uint8Array(head.width * head.height * 4);
  let at = 0;
  for (const [nth, { width, height }] of sizes.entries()) {
    const [left, top, across, down] = passes[nth] ?? WHOLE[0];
    const line = lineOf(width);
    let before: Buffer = Buffer.alloc(line - 1);
    for (let y = 0; y < height; y += 1, at += line) {
      const now = lines.subarray(at + 1, at + line);
      unfilter(lines[at] ?? 0, now, before, Math.max(1, bits >> 3));
      before = now;
      const place = (x: number) => ((top + y * down) * (head?.width ?? 0) + left + x * across) * 4;
      points(head, now, width, { list, glass }, (x, r, g, b, a) => {
        const to = place(x);
        done[to] = r;
        done[to + 1] = g;
        done[to + 2] = b;
        done[to + 3] = a;
      });
    }
  }
  return { width: head.width, height: head.height, data: done };
}

function* chunksOf(bytes: Buffer): Generator<{ readonly kind: string; readonly data: Buffer }> {
  for (let at = SIGN.length; at + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    if (kind === "IEND") return;
    if (at + 12 + length > bytes.length) throw new PictureFault("it is a PNG that ends too early");
    yield { kind, data: bytes.subarray(at + 8, at + 8 + length) };
    at += 12 + length;
  }
}

function headOf(data: Buffer): Head {
  if (data.length !== 13) throw new PictureFault("it is a damaged PNG");
  const [width, height] = [data.readUInt32BE(0), data.readUInt32BE(4)];
  const [depth = 0, color = 0, , , interlaced = 0] = data.subarray(8);
  if (DEPTHS[color]?.includes(depth) !== true || interlaced > 1)
    throw new PictureFault("it is a PNG of a kind that does not exist");
  mustBeSane(width, height);
  return { width, height, depth, color, isInterlaced: interlaced === 1 };
}

/** Never more than what the head has promised. */
function unpacked(packed: Buffer, length: number): Buffer {
  let whole: Buffer;
  try {
    whole = inflateSync(packed, { maxOutputLength: length });
  } catch {
    throw new PictureFault("it is a damaged PNG");
  }
  if (whole.length < length) throw new PictureFault("it is a PNG that ends too early");
  return whole;
}

/** Each line says how it was made from its neighbours. */
function unfilter(kind: number, now: Buffer, above: Buffer, step: number): void {
  if (kind > 4) throw new PictureFault("it is a damaged PNG");
  if (kind === 0) return;
  for (let at = 0; at < now.length; at += 1) {
    const left = at < step ? 0 : (now[at - step] ?? 0);
    const up = above[at] ?? 0;
    const corner = at < step ? 0 : (above[at - step] ?? 0);
    const more =
      kind === 1
        ? left
        : kind === 2
          ? up
          : kind === 3
            ? (left + up) >> 1
            : nearest(left, up, corner);
    now[at] = (now[at] ?? 0) + more;
  }
}

function nearest(left: number, up: number, corner: number): number {
  const [toLeft, toUp] = [Math.abs(up - corner), Math.abs(left - corner)];
  const toCorner = Math.abs(left + up - 2 * corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

type Put = (x: number, red: number, green: number, blue: number, solid: number) => void;

/** The points of one line. Of a value with 16 bits the upper ones are enough for an eye. */
function points(
  { depth, color }: Head,
  line: Buffer,
  width: number,
  { list, glass }: { readonly list: Buffer; readonly glass: Buffer },
  put: Put,
): void {
  const values = VALUES[color] ?? 1;
  const most = (1 << Math.min(depth, 8)) - 1;
  const raw = (nth: number): number => {
    if (depth === 16) return line.readUInt16BE(nth * 2);
    if (depth === 8) return line[nth] ?? 0;
    const bit = nth * depth;
    return ((line[bit >> 3] ?? 0) >> (8 - depth - (bit & 7))) & most;
  };
  const shown = (value: number) => (depth === 16 ? value >> 8 : Math.round((value * 255) / most));
  // One color of the whole picture can be called clear.
  const clear = (nth: number) => (glass.length >= (nth + 1) * 2 ? glass.readUInt16BE(nth * 2) : -1);
  for (let x = 0; x < width; x += 1) {
    const at = x * values;
    const first = raw(at);
    if (color === 3) {
      if (first * 3 + 2 >= list.length) throw new PictureFault("it is a damaged PNG");
      const [red = 0, green = 0, blue = 0] = list.subarray(first * 3, first * 3 + 3);
      put(x, red, green, blue, glass[first] ?? 255);
    } else if (values < 3) {
      const gray = shown(first);
      const solid = values === 2 ? shown(raw(at + 1)) : first === clear(0) ? 0 : 255;
      put(x, gray, gray, gray, solid);
    } else {
      const [green, blue] = [raw(at + 1), raw(at + 2)];
      const isClear = first === clear(0) && green === clear(1) && blue === clear(2);
      const solid = values === 4 ? shown(raw(at + 3)) : isClear ? 0 : 255;
      put(x, shown(first), shown(green), shown(blue), solid);
    }
  }
}

export function writePng(from: Pixels): Buffer {
  const { width, height, data } = from;
  const values = isSolid(from) ? 3 : 4;
  const line = width * values;
  const lines = Buffer.alloc(height * (line + 1));
  let above = Buffer.alloc(line);
  for (let y = 0; y < height; y += 1) {
    const now = Buffer.alloc(line);
    for (let x = 0; x < width; x += 1) {
      for (let nth = 0; nth < values; nth += 1)
        now[x * values + nth] = data[(y * width + x) * 4 + nth] ?? 0;
    }
    // The difference to the point on the left or above packs best. The smaller sum of both is a good guess.
    const left = differences(now, (at) => (at < values ? 0 : (now[at - values] ?? 0)));
    const line_above = above;
    const up = differences(now, (at) => line_above[at] ?? 0);
    const isUp = sumOf(up) < sumOf(left);
    lines[y * (line + 1)] = isUp ? 2 : 1;
    (isUp ? up : left).copy(lines, y * (line + 1) + 1);
    above = now;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, values === 3 ? 2 : 6], 8);
  const parts = [
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(lines)),
    chunk("IEND", Buffer.alloc(0)),
  ];
  return Buffer.concat([SIGN, ...parts]);
}

function differences(now: Buffer, other: (at: number) => number): Buffer {
  const done = Buffer.alloc(now.length);
  for (let at = 0; at < now.length; at += 1) done[at] = (now[at] ?? 0) - other(at);
  return done;
}

const sumOf = (line: Buffer): number => {
  let sum = 0;
  for (const value of line) sum += value < 128 ? value : 256 - value;
  return sum;
};

function chunk(kind: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
  const whole = Buffer.alloc(body.length + 8);
  whole.writeUInt32BE(data.length, 0);
  body.copy(whole, 4);
  whole.writeUInt32BE(crc32(body), body.length + 4);
  return whole;
}

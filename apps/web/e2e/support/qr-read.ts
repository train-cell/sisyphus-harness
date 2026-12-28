/**
 * Reads the text out of a QR code, as the camera of a phone does (ISO/IEC 18004), so that a test does not ask the library that has drawn it.
 * It knows what a pairing needs: versions 1 to 6 with error correction M, and text as bytes. It corrects nothing: a drawing has no dirt.
 */
import type { Locator } from "@playwright/test";
import { expect } from "./pages.ts";

/** For error correction M: how many blocks there are, and how many bytes of data each of them has. */
const BLOCKS: readonly (readonly [number, number])[] = [
  [1, 16],
  [1, 28],
  [1, 44],
  [2, 32],
  [2, 43],
  [4, 27],
];
const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

export function readCode(isDark: (row: number, column: number) => boolean, size: number): string {
  const version = (size - 17) / 4;
  const blocks = BLOCKS[version - 1];
  if (!Number.isInteger(version) || blocks === undefined)
    throw new Error(`no code of ${size} modules is read here`);
  const bit = (row: number, column: number) => (isDark(row, column) ? 1 : 0);

  // The format stands beside the finder at the top left: two bits for the correction, three for the mask, and ten that check them.
  let format = 0;
  for (let at = 0; at <= 5; at += 1) format = (format << 1) | bit(8, at);
  for (const [row, column] of [
    [8, 7],
    [8, 8],
    [7, 8],
  ] as const)
    format = (format << 1) | bit(row, column);
  for (let at = 5; at >= 0; at -= 1) format = (format << 1) | bit(at, 8);
  format ^= 0b101010000010010;
  if (format >> 13 !== 0b00) throw new Error("the code has another error correction than M");
  const mask = MASKS[(format >> 10) & 0b111];
  if (mask === undefined) throw new Error("the code has no mask");

  const middle = size - 7;
  const isFixed = (row: number, column: number): boolean =>
    (row < 9 && column < 9) ||
    (row < 9 && column >= size - 8) ||
    (row >= size - 8 && column < 9) ||
    row === 6 ||
    column === 6 ||
    (version > 1 && Math.abs(row - middle) <= 2 && Math.abs(column - middle) <= 2);

  const bits: number[] = [];
  let isUp = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = isUp ? size - 1 - step : step;
      for (const column of [right, right - 1])
        if (!isFixed(row, column)) bits.push(bit(row, column) ^ (mask(row, column) ? 1 : 0));
    }
    isUp = !isUp;
  }
  const byteAt = (at: number) => Number.parseInt(bits.slice(at * 8, at * 8 + 8).join(""), 2);
  const [count, length] = blocks;
  const data: number[] = [];
  for (let block = 0; block < count; block += 1)
    for (let at = 0; at < length; at += 1) data.push(byteAt(at * count + block));

  const stream = data.map((one) => one.toString(2).padStart(8, "0")).join("");
  if (stream.slice(0, 4) !== "0100") throw new Error("the code has no text as bytes");
  const letters = Number.parseInt(stream.slice(4, 12), 2);
  const text = Array.from({ length: letters }, (_, at) =>
    Number.parseInt(stream.slice(12 + at * 8, 20 + at * 8), 2),
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(text));
}

/** The dark squares of a picture as `row column`, with its border, and the number of squares on a side. */
export async function drawnIn(picture: Locator): Promise<{ dark: Set<string>; side: number }> {
  const { side, path } = await picture.evaluate((svg) => ({
    side: Number(svg.getAttribute("viewBox")?.split(" ")[2]),
    path: svg.querySelector("path")?.getAttribute("d") ?? "",
  }));
  const dark = new Set([...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${y} ${x}`));
  return { dark, side };
}

/** What a camera reads in the picture: each square of it, as it is drawn. */
export async function readPicture(picture: Locator): Promise<string> {
  const { dark, side } = await drawnIn(picture);
  const border = Math.min(...[...dark].map((one) => Number(one.split(" ")[0])));
  // A camera needs four light squares around the code.
  expect(border).toBeGreaterThanOrEqual(4);
  return readCode(
    (row, column) => dark.has(`${row + border} ${column + border}`),
    side - 2 * border,
  );
}

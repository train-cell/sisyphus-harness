/** Pictures are made anew from their points. What the test writes with other programs of this computer is read here, and the other way round. */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { readJpeg, writeJpeg } from "../src/files/picture/jpeg.ts";
import { fitted, onPaper, type Pixels, turned } from "../src/files/picture/pixels.ts";
import { readPng, writePng } from "../src/files/picture/png.ts";
import { LONGEST_SIDE, MOST_PREPARED_BYTES, prepared } from "../src/files/picture/prepare.ts";
import { isPicture, preparePicture } from "../src/files/picture.ts";

const folder = mkdtempSync(join(tmpdir(), "harness-picture-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const SIPS = "/usr/bin/sips";
const never = new AbortController().signal;

/** Every point has its own color: it says where it stands. */
function drawn(width: number, height: number, solid = 255): Pixels {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      data.set([(x * 255) / width, (y * 255) / height, (x + y) % 256, solid], (y * width + x) * 4);
  return { width, height, data };
}

/** A PNG out of finished lines, each with its filter in front. */
function png(
  head: readonly number[],
  lines: Buffer,
  more: readonly [string, Buffer][] = [],
): Buffer {
  const [width = 0, height = 0, depth = 8, color = 2, interlaced = 0] = head;
  const first = Buffer.alloc(13);
  first.writeUInt32BE(width, 0);
  first.writeUInt32BE(height, 4);
  first.set([depth, color, 0, 0, interlaced], 8);
  const parts: [string, Buffer][] = [["IHDR", first], ...more, ["IDAT", deflateSync(lines)]];
  const chunks = [...parts, ["IEND", Buffer.alloc(0)] as const].map(([kind, data]) => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  });
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...chunks]);
}

const colors = ({ data }: Pixels): string[] =>
  Array.from({ length: data.length / 4 }, (_, nth) =>
    Buffer.from(data.subarray(nth * 4, nth * 4 + 4)).toString("hex"),
  );

describe("a PNG", () => {
  it("comes back point for point, with and without glass", () => {
    for (const picture of [drawn(37, 23), drawn(5, 9, 128), drawn(1, 1)])
      expect(readPng(writePng(picture))).toEqual(picture);
  });

  it.each([
    ["gray with one bit", [9, 1, 1, 0], "00aa80", ["ffffffff", "000000ff", "ffffffff"]],
    ["gray with two bits", [4, 1, 2, 0], "001b", ["000000ff", "555555ff", "aaaaaaff", "ffffffff"]],
    ["gray with sixteen bits", [1, 1, 16, 0], "00abcd", ["abababff"]],
    ["gray with glass", [1, 1, 8, 4], "008040", ["80808040"]],
    ["colors with sixteen bits", [1, 1, 16, 2], "00aa22bb44cc66", ["aabbccff"]],
    ["colors with glass", [1, 1, 8, 6], "000a0b0c0d", ["0a0b0c0d"]],
  ])("is read when it is %s", (_what, head, lines, expected) => {
    const read = readPng(png(head, Buffer.from(lines, "hex")));
    expect(colors(read).slice(0, expected.length)).toEqual(expected);
  });

  it("is read when its colors come from a list, and one of them is clear", () => {
    const list = Buffer.from("ff000000ff000000ff", "hex");
    const glass = Buffer.from("ff80", "hex");
    const read = readPng(
      png([3, 1, 4, 3], Buffer.from("000120", "hex"), [
        ["PLTE", list],
        ["tRNS", glass],
      ]),
    );
    expect(colors(read)).toEqual(["ff0000ff", "00ff0080", "0000ffff"]);
    const clear = png([2, 1, 8, 0], Buffer.from("000709", "hex"), [
      ["tRNS", Buffer.from("0009", "hex")],
    ]);
    expect(colors(readPng(clear))).toEqual(["070707ff", "09090900"]);
    const wrong = png([1, 1, 8, 3], Buffer.from("0009", "hex"), [["PLTE", list]]);
    expect(() => readPng(wrong)).toThrow("a damaged PNG");
  });

  it("is read by each of the five ways to write a line", () => {
    // One gray value is 10, 20, 30 … in each line, whatever the way says.
    const lines = "000a141e" + "010a0a0a" + "02000000" + "03050505" + "04000a0a";
    const read = readPng(png([3, 5, 8, 0], Buffer.from(lines, "hex")));
    const rows = Array.from({ length: 5 }, (_, y) => colors(read).slice(y * 3, y * 3 + 3));
    for (const row of rows.slice(0, 3)) expect(row).toEqual(["0a0a0aff", "141414ff", "1e1e1eff"]);
    // Half of the left and the upper one: 5+5, 5+(10+20)/2, 5+(20+30)/2.
    expect(rows[3]).toEqual(["0a0a0aff", "141414ff", "1e1e1eff"]);
    // The nearest of three: 0+10, 10+20 (up), 10+30 (up).
    expect(rows[4]).toEqual(["0a0a0aff", "1e1e1eff", "282828ff"]);
  });

  it("is read when it is interlaced, also a tiny one", () => {
    for (const [width, height] of [
      [9, 11],
      [1, 1],
      [3, 2],
      [8, 8],
      [5, 1],
    ] as const) {
      const from = drawn(width, height);
      const lines: number[] = [];
      for (const [left, top, across, down] of [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ] as const)
        for (let y = top; y < height && left < width; y += down) {
          lines.push(0);
          for (let x = left; x < width; x += across)
            lines.push(...from.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));
        }
      expect(readPng(png([width, height, 8, 6, 1], Buffer.from(lines)))).toEqual(from);
    }
  });

  it("is refused in words when it is damaged or lies about its size", () => {
    const good = writePng(drawn(20, 20));
    const small = Buffer.from("00", "hex");
    for (const [bad, why] of [
      [good.subarray(0, 60), "ends too early"],
      [good.subarray(0, 19), "damaged"],
      [png([5, 5, 8, 2], small), "ends too early"],
      [png([5, 5, 3, 2], small), "does not exist"],
      [png([0, 5, 8, 2], small), "no points"],
      [png([100_000, 100_000, 8, 2], small), "more than anybody needs"],
      [png([1, 1, 8, 0], Buffer.from("0900", "hex")), "damaged"],
      // It would unpack to 64 MB, and the head has promised four bytes.
      [png([1, 1, 8, 2], Buffer.alloc(64 << 20)), "damaged"],
    ] as const)
      expect(() => readPng(bad), why).toThrow(why);
  });
});

describe("a picture that is too large", () => {
  it("is made smaller by the mean of its points", () => {
    const four = { width: 4, height: 2, data: new Uint8Array(32) };
    for (const [nth, gray] of [0, 100, 200, 200, 100, 200, 200, 200].entries())
      four.data.set([gray, gray, gray, 255], nth * 4);
    expect(colors(fitted(four, 2))).toEqual(["646464ff", "c8c8c8ff"]);
    // The color of a clear point does not count.
    const glass = { width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 0, 0, 0, 255, 255]) };
    expect(colors(fitted(glass, 1))).toEqual(["0000ff80"]);
    expect(fitted(four, 4)).toBe(four);
    const long = fitted(drawn(1_000, 3), 100);
    expect([long.width, long.height]).toEqual([100, 1]);
  });

  it("fits into a request, as a PNG when that is enough and else as a JPEG", () => {
    const plain = prepared(writePng(onPaper(drawn(3_000, 1_000, 0))));
    expect([plain.mimeType, plain.width, plain.height]).toEqual(["image/png", LONGEST_SIDE, 523]);
    expect(plain.was).toEqual({ width: 3_000, height: 1_000 });
    const noise = { width: 1_200, height: 900, data: new Uint8Array(randomBytes(1_200 * 900 * 4)) };
    const photo = prepared(writePng(noise));
    expect(photo.mimeType).toBe("image/jpeg");
    expect(photo.bytes.length).toBeLessThanOrEqual(MOST_PREPARED_BYTES);
  });
});

describe("a JPEG", () => {
  it("is turned as a person sees it", () => {
    // Two columns and three lines, each point with a number of its own.
    const from = { width: 2, height: 3, data: new Uint8Array(24) };
    for (let nth = 0; nth < 6; nth += 1) from.data[nth * 4] = nth;
    const seen = (orientation: number) => {
      const { width, height, data } = turned(from, orientation);
      const all = Array.from({ length: 6 }, (_, nth) => data[nth * 4]);
      return `${width}x${height} ${all.join("")}`;
    };
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(seen)).toEqual([
      "2x3 012345",
      "2x3 103254",
      "2x3 543210",
      "2x3 452301",
      "3x2 024135",
      "3x2 420531",
      "3x2 531420",
      "3x2 135024",
      "2x3 012345",
    ]);
  });

  it("loses what a camera wrote beside the points, and keeps how it was held", () => {
    const words = "place 37.9838 N, 23.7275 E";
    const tiff = Buffer.alloc(26);
    tiff.write("II*\0", 0, "latin1");
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(6, 18);
    const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from(words)]);
    const mark = Buffer.from([0xff, 0xe1, 0, 0]);
    mark.writeUInt16BE(body.length + 2, 2);
    const plain = writeJpeg(drawn(60, 40));
    const photo = Buffer.concat([plain.subarray(0, 2), mark, body, plain.subarray(2)]);
    const { bytes, width, height } = prepared(photo);
    expect([width, height]).toEqual([40, 60]);
    expect(photo.includes(words)).toBe(true);
    expect(bytes.includes(words)).toBe(false);
    expect(prepared(plain)).toMatchObject({ width: 60, height: 40 });
  });

  it("is refused in words when it is damaged or too large", () => {
    const good = writeJpeg(drawn(64, 64));
    const large = Buffer.from(good);
    const frame = large.indexOf(Buffer.from([0xff, 0xc0]));
    large.writeUInt16BE(60_000, frame + 5);
    large.writeUInt16BE(60_000, frame + 7);
    expect(() => readJpeg(large)).toThrow("more than anybody needs");
    expect(() => readJpeg(good.subarray(0, 40))).toThrow("damaged JPEG");
    expect(() => readJpeg(Buffer.from("ffd8ff", "hex"))).toThrow("damaged JPEG");
  });
});

describe.runIf(existsSync(SIPS))("the programs of this computer", () => {
  it("read what is written here, and write what is read here", () => {
    const [mine, theirs, photo] = ["a.png", "b.png", "c.jpg"].map((name) => join(folder, name));
    writeFileSync(mine as string, writePng(drawn(120, 80)));
    const asked = (...words: string[]) => spawnSync(SIPS, words, { encoding: "utf8" }).stdout;
    expect(asked("-g", "pixelWidth", mine as string)).toContain("pixelWidth: 120");
    asked("-z", "40", "60", mine as string, "--out", theirs as string);
    expect(readPng(readFileSync(theirs as string))).toMatchObject({ width: 60, height: 40 });
    asked("-s", "format", "jpeg", mine as string, "--out", photo as string);
    const read = readJpeg(readFileSync(photo as string));
    expect([read.width, read.height]).toEqual([120, 80]);
    // The right lower corner is red and green, as it was drawn.
    const at = (79 * 120 + 118) * 4;
    expect(read.data[at]).toBeGreaterThan(200);
    expect(read.data[at + 1]).toBeGreaterThan(200);
  });
});

describe("the thread", () => {
  it("gives the picture, or says why there is none", async () => {
    const done = await preparePicture(writePng(drawn(30, 20)), never);
    expect(readPng(done.bytes)).toEqual(drawn(30, 20));
    await expect(preparePicture(Buffer.from("GIF89a"), never)).rejects.toMatchObject({
      ...{ code: "ERR_PICTURE", effect: "none" },
      message: expect.stringContaining("it is no PNG and no JPEG"),
    });
  });

  it("ends with the run", async () => {
    const stop = new AbortController();
    const large = writePng(onPaper(drawn(4_000, 3_000, 0)));
    const asked = preparePicture(large, stop.signal);
    stop.abort(new Error("the run is over"));
    await expect(asked).rejects.toThrow("the run is over");
  });
});

it("a name says whether a file is a picture", () => {
  expect(["a.PNG", "b.jpeg", "c.heic", "d.svg", "png"].map(isPicture)).toEqual([
    ...[true, true, true, false, false],
  ]);
});

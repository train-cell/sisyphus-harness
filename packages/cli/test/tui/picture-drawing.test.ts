/** A picture as lines of the conversation: made from its points alone, in the size of the terminal, for both ways of drawing. */
import { crc32 } from "node:zlib";
import { resetCapabilitiesCache, setCapabilityOverrides } from "@earendil-works/pi-tui";
import { type Pixels, pngOf, pointsOf } from "@harness/tools/picture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PictureTerminal } from "../../src/tui/picture/ask.ts";
import { drawingOf, MOST_COLUMNS, MOST_ROWS } from "../../src/tui/picture/drawing.ts";
import { itermFiles, kittyFiles } from "./support/sent-pictures.ts";

const ESC = "\u001b";
const CELL = { widthPx: 10, heightPx: 20 };
const KITTY: PictureTerminal = { way: "kitty", cell: CELL };
const ITERM: PictureTerminal = { way: "iterm2", cell: CELL };
const never = new AbortController().signal;

/** Every point has another color, so a wrong place is seen. */
const picture = (width: number, height: number): Pixels => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      data.set([x % 256, y % 256, (x * y) % 256, 255], (y * width + x) * 4);
  return { width, height, data };
};

/** A PNG with a text beside its points, and words after its end: what a stranger could hide in a file. */
function withHidden(points: Pixels, words: string): Buffer {
  const png = pngOf(points);
  const body = Buffer.from(`tEXtComment\0${words}`, "latin1");
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  const end = png.length - 12;
  return Buffer.concat([png.subarray(0, end), chunk, png.subarray(end), Buffer.from(words)]);
}

beforeAll(() => setCapabilityOverrides({ images: "kitty" }));
afterAll(() => {
  setCapabilityOverrides({});
  resetCapabilitiesCache();
});

describe("a picture in the conversation", () => {
  it("goes to kitty whole, in the first of its lines, with as many lines as it is high", async () => {
    const points = picture(200, 100);
    const lines = drawingOf(points, KITTY).lines(80);
    // 200 points are 20 letters, and 100 points are 5 lines.
    expect(lines).toHaveLength(5);
    expect(lines.slice(1).join("")).toBe("");
    const [first = ""] = lines;
    expect(first.startsWith(`  ${ESC}_G`)).toBe(true);
    expect(first).toMatch(/,c=20,r=5,/u);
    expect(await pointsOf(kittyFiles(first)[0] ?? Buffer.of(), 10_000, never)).toEqual(points);
  });

  it("goes to iTerm2 in one strip for each line, and the strips together are the picture", async () => {
    const points = picture(120, 90);
    const lines = drawingOf(points, ITERM).lines(80);
    expect(lines.length).toBeGreaterThan(3);
    const sent = lines.flatMap(itermFiles);
    expect(sent).toHaveLength(lines.length);
    const strips = await Promise.all(sent.map(({ file }) => pointsOf(file, 10_000, never)));
    expect(strips.reduce((sum, { height }) => sum + height, 0)).toBe(points.height);
    expect(Buffer.concat(strips.map(({ data }) => data))).toEqual(Buffer.from(points.data));
    for (const { how } of sent) expect(how).toContain(";width=12;height=1;");
  });

  it.each([KITTY, ITERM])(
    "has nothing of its file but the points: no text beside them and no words after the end (%o)",
    async (to) => {
      const words = "\u001b]52;c;c3RvbGVu\u0007 a word of a stranger";
      const file = withHidden(picture(64, 40), words);
      expect(file.includes("a word of a stranger")).toBe(true);
      const drawing = drawingOf(await pointsOf(file, 600, never), to);
      const sent = drawing.lines(80).join("\n");
      const files =
        to.way === "kitty" ? kittyFiles(sent) : itermFiles(sent).map(({ file }) => file);
      const data = Buffer.concat(files);
      expect(data.length).toBeGreaterThan(0);
      for (const place of [sent, data.toString("latin1")]) {
        expect(place).not.toContain("a word of a stranger");
        expect(place).not.toContain("tEXt");
        expect(place).not.toContain("]52;");
      }
    },
  );

  it.each([KITTY, ITERM])(
    "is as large as it is, and at most so many letters and lines (%o)",
    async (to) => {
      const small = drawingOf(picture(30, 20), to).lines(80);
      expect(small).toHaveLength(1);
      expect(small[0]).toMatch(/[,;](?:c|width)=[34][,;]/u);
      expect(drawingOf(picture(200, 2_000), to).lines(80)).toHaveLength(MOST_ROWS);
      const wide = drawingOf(picture(900, 100), to);
      const columnsIn = (width: number) =>
        Number(/[,;](?:c|width)=(\d+)/u.exec(wide.lines(width)[0] ?? "")?.[1]);
      expect(columnsIn(200)).toBe(MOST_COLUMNS);
      expect(columnsIn(30)).toBe(27);
      // No room at all: then only the line of the call stands there.
      expect(wide.lines(6)).toEqual([]);
    },
  );
});

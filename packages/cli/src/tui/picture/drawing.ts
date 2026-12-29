/**
 * A picture as lines of the conversation. What goes to the terminal is written here anew from the points of the picture: nothing of its file goes
 * along, so nothing in a file can speak to the terminal.
 */
import { allocateImageId, renderImage } from "@earendil-works/pi-tui";
import { type Pixels, pngOf } from "@harness/tools/picture";
import type { PictureTerminal } from "./ask.ts";

/** In letters. A picture is there to be seen beside the words, and not in the place of them. */
export const MOST_COLUMNS = 60;
export const MOST_ROWS = 15;
/** In the column of the words of the model. */
const BEFORE = "  ";
const LEAST_COLUMNS = 4;

export interface Drawing {
  /** The lines for this width. The first one, or each one, holds a part of the picture; empty when there is no room for it. */
  lines(width: number): readonly string[];
}

export function drawingOf(points: Pixels, { way, cell }: PictureTerminal): Drawing {
  const png = way === "kitty" ? pngOf(points).toString("base64") : "";
  // By this name the library takes the picture away again and shows the part of it that is on the screen.
  const imageId = allocateImageId();
  const size = { widthPx: points.width, heightPx: points.height };
  let known: { readonly width: number; readonly lines: readonly string[] } | null = null;
  const draw = (width: number): readonly string[] => {
    // Never larger than it is: a small sign would become a cloud.
    const own = Math.ceil(points.width / cell.widthPx);
    const most = Math.min(MOST_COLUMNS, width - BEFORE.length - 1);
    if (most < LEAST_COLUMNS) return [];
    const { columns, rows } = sizeOf(points, cell, Math.min(most, own));
    if (way === "iterm2") return stripsOf(points, columns, rows);
    const drawn = renderImage(png, size, {
      ...{ maxWidthCells: columns, maxHeightCells: rows, moveCursor: false },
      imageId,
    });
    if (drawn === null) return [];
    return [`${BEFORE}${drawn.sequence}`, ...Array.from({ length: drawn.rows - 1 }, () => "")];
  };
  return {
    lines(width) {
      if (known?.width !== width) known = { width, lines: draw(width) };
      return known.lines;
    },
  };
}

/** In letters: at most so wide, at most `MOST_ROWS` high, and as wide for its height as the picture is. */
function sizeOf(
  { width, height }: Pixels,
  cell: PictureTerminal["cell"],
  most: number,
): { readonly columns: number; readonly rows: number } {
  const highFor = (columns: number) =>
    Math.ceil((columns * cell.widthPx * height) / width / cell.heightPx);
  if (highFor(most) <= MOST_ROWS) return { columns: most, rows: Math.max(1, highFor(most)) };
  const columns = Math.floor((MOST_ROWS * cell.heightPx * width) / height / cell.widthPx);
  return { columns: Math.max(1, Math.min(most, columns)), rows: MOST_ROWS };
}

/** One picture for each line, because this way of drawing knows no part of a picture, and lines come and go one by one. */
function stripsOf(points: Pixels, columns: number, rows: number): readonly string[] {
  const all = Math.min(rows, points.height);
  const line = points.width * 4;
  return Array.from({ length: all }, (_, at) => {
    const top = Math.floor((at * points.height) / all);
    const bottom = Math.floor(((at + 1) * points.height) / all);
    const data = points.data.subarray(top * line, bottom * line);
    const strip = pngOf({ width: points.width, height: bottom - top, data });
    const how = `inline=1;size=${strip.length};width=${columns};height=1;preserveAspectRatio=0;doNotMoveCursor=1`;
    return `${BEFORE}\u001b]1337;File=${how}:${strip.toString("base64")}\u0007`;
  });
}

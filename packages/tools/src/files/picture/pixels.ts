/** A picture as its points: four bytes each for red, green, blue and how solid it is. */

export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** A file is a claim. A picture with more points than this is not unpacked. */
export const MOST_POINTS = 50_000_000;

/** Why a file is no picture that can be read. The words go to the model. */
export class PictureFault extends Error {
  override readonly name = "PictureFault";
}

export function mustBeSane(width: number, height: number): void {
  if (width < 1 || height < 1) throw new PictureFault("it has no points");
  if (width * height > MOST_POINTS)
    throw new PictureFault(`it has ${width} × ${height} points, more than anybody needs to see`);
}

/** The same picture with its longer side at most `side`. Each new point is the mean of those that it stands for. */
export function fitted(from: Pixels, side: number): Pixels {
  const shrink = Math.max(from.width, from.height) / side;
  if (shrink <= 1) return from;
  const width = Math.max(1, Math.round(from.width / shrink));
  const height = Math.max(1, Math.round(from.height / shrink));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const [top, bottom] = span(y, height, from.height);
    for (let x = 0; x < width; x += 1) {
      const [left, right] = span(x, width, from.width);
      let [red, green, blue, solid] = [0, 0, 0, 0];
      for (let row = top; row < bottom; row += 1) {
        for (let at = (row * from.width + left) * 4; at < (row * from.width + right) * 4; at += 4) {
          // What is not solid has a color too, and nobody sees it.
          const weight = from.data[at + 3] ?? 0;
          red += (from.data[at] ?? 0) * weight;
          green += (from.data[at + 1] ?? 0) * weight;
          blue += (from.data[at + 2] ?? 0) * weight;
          solid += weight;
        }
      }
      const to = (y * width + x) * 4;
      if (solid > 0) data.set([red / solid, green / solid, blue / solid].map(Math.round), to);
      data[to + 3] = Math.round(solid / ((bottom - top) * (right - left)));
    }
  }
  return { width, height, data };
}

/** Which old lines one new line stands for: at least one. */
function span(at: number, all: number, before: number): readonly [number, number] {
  const first = Math.floor((at * before) / all);
  return [first, Math.max(first + 1, Math.floor(((at + 1) * before) / all))];
}

/** As a person sees it: a camera that is held upright writes the lines as they come and says beside them how to turn them (1 to 8). */
export function turned(from: Pixels, orientation: number): Pixels {
  if (orientation < 2 || orientation > 8) return from;
  const isOnItsSide = orientation > 4;
  const [width, height] = isOnItsSide ? [from.height, from.width] : [from.width, from.height];
  const old = new Uint32Array(from.data.slice().buffer);
  const data = new Uint32Array(old.length);
  const [right, bottom] = [from.width - 1, from.height - 1];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [column, row] = isOnItsSide ? [y, x] : [x, y];
      const isMirrored = [2, 3, 7, 8].includes(orientation);
      const isUpsideDown = [3, 4, 6, 7].includes(orientation);
      const oldColumn = isMirrored ? right - column : column;
      const oldRow = isUpsideDown ? bottom - row : row;
      data[y * width + x] = old[oldRow * from.width + oldColumn] ?? 0;
    }
  }
  return { width, height, data: new Uint8Array(data.buffer) };
}

export const isSolid = ({ data }: Pixels): boolean => {
  for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) return false;
  return true;
};

/** On white paper, for a form that knows no glass. */
export function onPaper({ width, height, data }: Pixels): Pixels {
  const done = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += 4) {
    const solid = (data[at + 3] ?? 0) / 255;
    for (let color = at; color < at + 3; color += 1)
      done[color] = Math.round((data[color] ?? 0) * solid + 255 * (1 - solid));
    done[at + 3] = 255;
  }
  return { width, height, data: done };
}

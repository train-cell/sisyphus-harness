/** Reads a drawn flowchart back as a person does: from the lower side of each box along the lines to the next one. It knows nothing of the program that drew. */

export interface Followed {
  readonly from: string;
  readonly to: string;
  readonly tail: string;
  readonly head: string;
}
type Way = "down" | "left" | "right";
const STEP = { down: [0, 1], left: [-1, 0], right: [1, 0] } as const;
/** From where a line goes on, by the sign on which somebody arrives. Nobody goes up: every line that is shared is shared above. */
const ON: Readonly<Record<Way, Readonly<Record<string, readonly Way[]>>>> = {
  down: {
    ...{ "│": ["down"], "┆": ["down"], "┘": ["left"], "└": ["right"], "┴": ["left", "right"] },
    ...{ "┤": ["left", "down"], "├": ["right", "down"], "┼": ["left", "right", "down"] },
  },
  left: {
    ...{ "─": ["left"], "┄": ["left"], "┌": ["down"], "┬": ["left", "down"] },
    // Two lines cross: this one goes on behind the other.
    ...{ "│": ["left"], "┆": ["left"] },
  },
  right: {
    ...{ "─": ["right"], "┄": ["right"], "┐": ["down"], "┬": ["right", "down"] },
    ...{ "│": ["right"], "┆": ["right"] },
  },
};
/** A drawing to the right is one downwards, seen in a mirror. */
const MIRRORED: Readonly<Record<string, string>> = {
  ...{ "│": "─", "─": "│", "┆": "┄", "┄": "┆", "┐": "└", "└": "┐", "├": "┬", "┬": "├" },
  ...{ "┤": "┴", "┴": "┤", "▶": "▼", "◀": "▲" },
};

export function mirrored(lines: readonly string[]): string[] {
  const width = Math.max(...lines.map((line) => line.length));
  return Array.from({ length: width }, (_, x) =>
    lines.map((line) => MIRRORED[line[x] ?? " "] ?? line[x] ?? " ").join(""),
  );
}

/** The boxes have one capital letter each, and the words of the edges have none. */
export function follow(lines: readonly string[]): Followed[] {
  const sign = (x: number, y: number) => lines[y]?.[x] ?? " ";
  const boxes = lines.flatMap((line, y) =>
    [...line].flatMap((name, x) => {
      if (!/[A-Z]/.test(name)) return [];
      const side = (step: -1 | 1) => {
        let at = x;
        while (!"│<>".includes(sign(at, y))) at += step;
        return at;
      };
      const end = (step: -1 | 1) => {
        let at = y;
        while (!"─".includes(sign(x, at))) at += step;
        return at;
      };
      return [{ name, left: side(-1), right: side(1), top: end(-1), bottom: end(1) }];
    }),
  );
  const boxAt = (x: number, y: number) =>
    boxes.find((one) => x >= one.left && x <= one.right && y >= one.top && y <= one.bottom);
  const found: Followed[] = [];
  const go = (from: string, tail: string, x: number, y: number, way: Way, head: string): void => {
    const box = boxAt(x, y);
    if (box !== undefined) {
      found.push({ from, to: box.name, tail, head });
      return;
    }
    const here = sign(x, y);
    const next = (to: Way, now = "") => {
      const [dx, dy] = STEP[to];
      go(from, tail, x + dx, y + dy, to, now);
    };
    const isHead = way === "down" && "▼xo".includes(here);
    // The words of an edge stand in its way, with a space on each side when it is level.
    const isBeside = here === " " && [-1, 1].some((step) => /[a-z0-9]/.test(sign(x, y + step)));
    if (isHead || (way === "down" && (isBeside || /[a-z0-9]/.test(here)))) {
      next("down", isHead ? here : "");
      return;
    }
    const on = ON[way][here];
    if (on === undefined) throw new Error(`a line from ${from} ends at ${x}, ${y}: "${here}"`);
    for (const to of on) next(to);
  };
  for (const box of boxes)
    for (let x = box.left; x <= box.right; x += 1) {
      const here = sign(x, box.bottom + 1);
      if ("▲xo".includes(here)) go(box.name, here, x, box.bottom + 2, "down", "");
      // A line of somebody else can pass or end here. One of this box goes up to it.
      else if ("▼│┆┘└┴┤├┼".includes(here)) go(box.name, "", x, box.bottom + 1, "down", "");
    }
  return found;
}

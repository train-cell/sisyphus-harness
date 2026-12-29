/**
 * Draws a flowchart in rows of boxes. Everything here is said along the drawing (`main`: down, or to the right) and across it (`cross`), so both
 * ways are the same work. An edge that leads back is laid the other way round, with its head at its beginning.
 */
import { broken } from "../../art/card.ts";
import { cells } from "../../show/look.ts";
import { Canvas, DOWN, LEFT, NoRoom, RIGHT, UP } from "./canvas.ts";
import type { Flow, FlowEdge, FlowNode, Head } from "./flow-read.ts";

/** A box, the words of an edge, or the place where a long edge passes a row. */
interface Piece {
  readonly kind: "box" | "words" | "bend";
  readonly node: FlowNode | null;
  readonly lines: readonly string[];
  main: number;
  cross: number;
  /** Its first square across the drawing. */
  at: number;
  readonly out: Trunk[];
  readonly in: Arrival[];
}
/** What leaves a piece at one place. Edges that share it have the same beginning, so they can be one line up to where they part. */
interface Trunk {
  readonly owner: number;
  readonly from: Piece;
  readonly isDotted: boolean;
  readonly tail: Head;
  readonly to: Arrival[];
  offset: number;
}
interface Arrival {
  readonly trunk: Trunk;
  readonly piece: Piece;
  readonly head: Head;
  offset: number;
}

const WORDS = [28, 18, 12];
const APART = [3, 4, 5];
const MOST_PIECES = 400;
const SWEEPS = 8;

/** Null: it does not fit, or it could not be drawn so that every line is clear. */
export function drawFlow(flow: Flow, width: number): string[] | null {
  // Whoever has a narrow screen reads a long way down, and not a cut one to the right.
  const isDown = flow.way === "TB" || flow.way === "BT";
  for (const down of [isDown, !isDown])
    for (const words of WORDS)
      for (const apart of APART) {
        try {
          return new Drawing(flow, down, words, apart).lines(width);
        } catch (error) {
          if (!(error instanceof NoRoom)) throw error;
        }
      }
  return null;
}

class Drawing {
  readonly #isDown: boolean;
  readonly #apart: number;
  readonly #rows: Piece[][] = [];
  #owners = 0;

  constructor(flow: Flow, isDown: boolean, words: number, apart: number) {
    this.#isDown = isDown;
    this.#apart = apart;
    const isBack = flow.way === "BT" || flow.way === "RL";
    const edges = flow.edges.map((edge) => (isBack ? turned(edge) : edge));
    if (edges.some(({ from, to }) => from === to)) throw new NoRoom("an edge to itself");
    const laid = forward(flow.nodes, edges);
    const levels = levelsOf(flow.nodes, laid);
    // The words of an edge have a row of their own behind the row in which it begins.
    const spoken = new Set(
      laid.filter(({ label }) => label !== "").map(({ from }) => levels.get(from) ?? 0),
    );
    const rowOf = (level: number) => level + [...spoken].filter((one) => one < level).length;
    const boxes = new Map(flow.nodes.map((node) => [node.id, this.#box(node, words)]));
    const row = (nth: number) => {
      this.#rows[nth] ??= [];
      return this.#rows[nth];
    };
    for (const [id, box] of boxes) row(rowOf(levels.get(id) ?? 0)).push(box);
    for (const edge of laid) {
      const [from, to] = [boxes.get(edge.from), boxes.get(edge.to)];
      if (from === undefined || to === undefined) continue;
      const first = rowOf(levels.get(edge.from) ?? 0);
      const last = rowOf(levels.get(edge.to) ?? 0);
      let before = from;
      for (let nth = first + 1; nth < last; nth += 1) {
        const isSpoken = nth === first + 1 && edge.label !== "";
        const next = isSpoken ? this.#words(edge.label) : piece("bend", null, [], 1, 1);
        row(nth).push(next);
        this.#join(before, next, edge, nth === first + 1 ? edge.tail : "", "");
        before = next;
      }
      this.#join(before, to, edge, before === from ? edge.tail : "", edge.head);
    }
    if (this.#rows.flat().length > MOST_PIECES) throw new NoRoom("it is too large");
  }

  #box(node: FlowNode, words: number): Piece {
    const lines = broken(node.text === "" ? " " : node.text, words);
    const [wide, high] = [Math.max(...lines.map(cells)) + 4, lines.length + 2];
    return this.#isDown
      ? piece("box", node, lines, high, wide)
      : piece("box", node, lines, wide, high);
  }

  #words(label: string): Piece {
    const line = label.replaceAll("\n", " ");
    const wide = cells(line);
    return this.#isDown
      ? piece("words", null, [line], 1, wide)
      : piece("words", null, [line], wide + 2, 1);
  }

  #join(from: Piece, to: Piece, edge: FlowEdge, tail: Head, head: Head): void {
    const { isDotted } = edge;
    let trunk = from.out.find((one) => one.isDotted === isDotted && one.tail === tail);
    if (trunk === undefined) {
      this.#owners += 1;
      trunk = { ...{ owner: this.#owners, from, isDotted, tail }, to: [], offset: 0 };
      from.out.push(trunk);
    }
    const arrival: Arrival = { trunk, piece: to, head, offset: 0 };
    trunk.to.push(arrival);
    to.in.push(arrival);
  }

  lines(width: number): string[] {
    this.#order();
    this.#places();
    const canvas = new Canvas(width, this.#isDown ? "upright" : "level");
    const pen = new Pen(canvas, this.#isDown);
    let main = 0;
    for (const [nth, row] of this.#rows.entries()) {
      const deep = Math.max(...row.map((one) => one.main));
      for (const one of row) pen.piece(one, main, main + deep);
      main += deep;
      if (nth < this.#rows.length - 1) main += pen.between(row, main, deep);
    }
    return canvas.lines();
  }

  /** Neighbors of a row stand where the ones stand to which they belong, so that few lines cross. */
  #order(): void {
    let best = this.#rows.map((row) => [...row]);
    let fewest = crossings(best);
    for (let sweep = 0; sweep < SWEEPS && fewest > 0; sweep += 1) {
      const isDown = sweep % 2 === 0;
      const rows = isDown ? this.#rows : [...this.#rows].reverse();
      for (const [nth, row] of rows.entries()) {
        const before = new Map((rows[nth - 1] ?? []).map((one, at) => [one, at]));
        const near = (one: Piece) =>
          isDown
            ? one.in.map(({ trunk }) => trunk.from)
            : one.out.flatMap(({ to }) => to.map((a) => a.piece));
        const wish = new Map(
          row.map((one, at) => [
            one,
            mean(
              near(one).map((other) => before.get(other) ?? 0),
              at,
            ),
          ]),
        );
        row.sort((a, b) => (wish.get(a) ?? 0) - (wish.get(b) ?? 0));
      }
      const now = crossings(this.#rows);
      if (now < fewest) [best, fewest] = [this.#rows.map((row) => [...row]), now];
    }
    for (const [nth, row] of best.entries()) this.#rows[nth] = row;
  }

  /** Where each piece stands across the drawing: as near as it can to what it belongs to, and never on another one. */
  #places(): void {
    this.#gates();
    for (const row of this.#rows) {
      let at = 0;
      for (const one of row) {
        one.at = at;
        at += one.cross + this.#gap(one);
      }
    }
    for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
      const isDown = sweep % 2 === 0;
      for (const row of isDown ? this.#rows : [...this.#rows].reverse()) {
        const wishes = row.map((one) =>
          isDown
            ? middle(
                one.in.map(({ trunk, offset }) => trunk.from.at + trunk.offset - offset),
                one.at,
              )
            : middle(
                one.out.flatMap(({ to, offset }) => to.map((a) => a.piece.at + a.offset - offset)),
                one.at,
              ),
        );
        this.#settle(row, wishes);
      }
    }
    const least = Math.min(...this.#rows.flat().map(({ at }) => at));
    for (const one of this.#rows.flat()) one.at -= least;
  }

  /** At which square of its side each line leaves or comes in. */
  #gates(): void {
    const nth = new Map(this.#rows.flatMap((row) => row.map((one, at) => [one, at] as const)));
    const at = (one: Piece) => nth.get(one) ?? 0;
    for (const one of this.#rows.flat()) {
      one.out.sort(
        (a, b) =>
          mean(
            a.to.map((t) => at(t.piece)),
            0,
          ) -
          mean(
            b.to.map((t) => at(t.piece)),
            0,
          ),
      );
      one.in.sort((a, b) => at(a.trunk.from) - at(b.trunk.from));
      const most = Math.max(one.in.length, one.out.length);
      if (one.kind === "box")
        one.cross = Math.max(one.cross, this.#isDown ? 2 * most + 1 : most + 2);
      for (const side of [one.in, one.out])
        for (const [place, gate] of side.entries()) gate.offset = gateOf(one, place, side.length);
    }
  }

  #gap(one: Piece): number {
    if (!this.#isDown) return 1;
    return one.kind === "bend" ? 2 : this.#apart;
  }

  /** Moves the pieces of a row to their wishes, in their order. Those that would push each other move together. */
  #settle(row: readonly Piece[], wishes: readonly number[]): void {
    const before: number[] = [];
    let sum = 0;
    for (const one of row) {
      before.push(sum);
      sum += one.cross + this.#gap(one);
    }
    const groups: { total: number; count: number }[] = [];
    for (const [nth, wish] of wishes.entries()) {
      let group = { total: wish - (before[nth] ?? 0), count: 1 };
      for (
        let last = groups.at(-1);
        last !== undefined && last.total / last.count > group.total / group.count;
        last = groups.at(-1)
      ) {
        group = { total: group.total + last.total, count: group.count + last.count };
        groups.pop();
      }
      groups.push(group);
    }
    let nth = 0;
    for (const { total, count } of groups)
      for (let k = 0; k < count; k += 1, nth += 1) {
        const one = row[nth];
        if (one !== undefined) one.at = Math.round(total / count) + (before[nth] ?? 0);
      }
  }
}

/** Writes on the canvas what is said along and across the drawing. */
class Pen {
  readonly #canvas: Canvas;
  readonly #isDown: boolean;
  readonly #back: number;
  readonly #on: number;
  readonly #before: number;
  readonly #after: number;

  constructor(canvas: Canvas, isDown: boolean) {
    this.#canvas = canvas;
    this.#isDown = isDown;
    [this.#back, this.#on] = isDown ? [UP, DOWN] : [LEFT, RIGHT];
    [this.#before, this.#after] = isDown ? [LEFT, RIGHT] : [UP, DOWN];
  }

  #line(main: number, cross: number, sides: number, { owner, isDotted }: Trunk): void {
    const [x, y] = this.#isDown ? [cross, main] : [main, cross];
    this.#canvas.line(x, y, sides, owner, isDotted);
  }

  #sign(main: number, cross: number, sign: string): void {
    const [x, y] = this.#isDown ? [cross, main] : [main, cross];
    this.#canvas.write(x, y, sign);
  }

  #straight(from: number, to: number, cross: number, trunk: Trunk): void {
    for (let main = from; main < to; main += 1)
      this.#line(main, cross, this.#back | this.#on, trunk);
  }

  /** A piece, and its lines up to the end of its row. What stands at the beginning of a line stands right behind its box, also in a deeper row. */
  piece(one: Piece, main: number, end: number): void {
    if (one.kind === "box") this.#box(one, main);
    else if (one.kind === "words") {
      const [line = ""] = one.lines;
      if (this.#isDown) this.#canvas.write(one.at, main, line);
      // On a level line the words need a space on both sides.
      else this.#canvas.write(main, one.at, ` ${line} `);
    }
    const from = one.kind === "bend" ? main : main + one.main;
    for (const trunk of one.out) {
      const cross = one.at + trunk.offset;
      const hasTail = trunk.tail !== "" && from < end;
      if (hasTail) this.#sign(from, cross, this.#head(trunk.tail, true));
      this.#straight(hasTail ? from + 1 : from, end, cross, trunk);
    }
  }

  #box(one: Piece, main: number): void {
    const [x, y] = this.#isDown ? [one.at, main] : [main, one.at];
    const [wide, high] = this.#isDown ? [one.cross, one.main] : [one.main, one.cross];
    const sides = one.node?.sides ?? "plain";
    const [a, b, c, d] = sides === "round" ? "╭╮╰╯" : "┌┐└┘";
    const [left, right] = sides === "asks" ? "<>" : sides === "double" ? "║║" : "││";
    this.#canvas.write(x, y, `${a}${"─".repeat(wide - 2)}${b}`);
    const above = Math.floor((high - 2 - one.lines.length) / 2);
    for (let nth = 0; nth < high - 2; nth += 1) {
      const line = one.lines[nth - above] ?? "";
      const free = wide - 2 - cells(line);
      const before = Math.floor(free / 2);
      const words = `${" ".repeat(before)}${line}${" ".repeat(free - before)}`;
      this.#canvas.write(x, y + 1 + nth, `${left}${words}${right}`);
    }
    this.#canvas.write(x, y + high - 1, `${c}${"─".repeat(wide - 2)}${d}`);
  }

  /** The lines between a row, which is so deep, and the next one. Gives how much room they have taken. */
  between(row: readonly Piece[], main: number, deep: number): number {
    const trunks = row.flatMap((one) => one.out);
    const start = (trunk: Trunk) => trunk.from.at + trunk.offset;
    const ends = (trunk: Trunk) => trunk.to.map((one) => ({ one, at: one.piece.at + one.offset }));
    const bent = trunks.filter((trunk) => ends(trunk).some(({ at }) => at !== start(trunk)));
    const tracks = tracksOf(
      bent.map((trunk) => ({ trunk, start: start(trunk), ends: ends(trunk).map(({ at }) => at) })),
    );
    // The one of a smaller box stands beside the larger ones already.
    const hasTailHere = ({ tail, from }: Trunk) => tail !== "" && from.main === deep;
    const hasTail = trunks.some(hasTailHere);
    const hasHead = trunks.some(({ to }) => to.some(({ head }) => head !== ""));
    const count = Math.max(0, ...[...tracks.values()].map((nth) => nth + 1));
    // To the right a line needs a piece of its own to be seen as one.
    const first = hasTail || !this.#isDown ? 1 : 0;
    const last = hasHead ? (this.#isDown ? 1 : 2) : this.#isDown && first + count > 0 ? 0 : 1;
    // A cross or a ring alone between two boxes would not say at which of them it is.
    const isVague = trunks.some(
      ({ tail, to }) => isMark(tail) || to.some(({ head }) => isMark(head)),
    );
    const room = Math.max(first + count + last, isVague ? 2 : 1);
    for (const trunk of trunks) {
      const from = start(trunk);
      const isHere = hasTailHere(trunk);
      if (isHere) this.#sign(main, from, this.#head(trunk.tail, true));
      const nth = tracks.get(trunk);
      let begin = main + (isHere ? 1 : 0);
      if (nth !== undefined) {
        const turn = main + first + nth;
        this.#straight(begin, turn, from, trunk);
        for (const { at } of ends(trunk)) this.#turn(turn, from, at, trunk);
        begin = turn + 1;
      }
      for (const { one, at } of ends(trunk)) {
        const end = main + room - (one.head === "" ? 0 : 1);
        this.#straight(begin, end, at, trunk);
        if (one.head !== "") this.#sign(end, at, this.#head(one.head, false));
      }
    }
    return room;
  }

  /** From where a line comes across to where it goes on. */
  #turn(main: number, from: number, to: number, trunk: Trunk): void {
    if (from === to) {
      this.#line(main, from, this.#back | this.#on, trunk);
      return;
    }
    const [there, home] = to > from ? [this.#after, this.#before] : [this.#before, this.#after];
    this.#line(main, from, this.#back | there, trunk);
    for (let cross = Math.min(from, to) + 1; cross < Math.max(from, to); cross += 1)
      this.#line(main, cross, this.#before | this.#after, trunk);
    this.#line(main, to, home | this.#on, trunk);
  }

  #head(head: Head, isBack: boolean): string {
    if (head !== ">") return head;
    if (this.#isDown) return isBack ? "▲" : "▼";
    return isBack ? "◀" : "▶";
  }
}

/** In which line across each bent one turns. Two of them stand in one only when there is room between them. */
function tracksOf(
  bent: readonly {
    readonly trunk: Trunk;
    readonly start: number;
    readonly ends: readonly number[];
  }[],
): Map<Trunk, number> {
  const tracks = new Map<Trunk, number>();
  let open = bent.map((one) => ({
    ...one,
    low: Math.min(one.start, ...one.ends),
    high: Math.max(one.start, ...one.ends),
  }));
  open.sort((a, b) => a.low - b.low);
  for (let nth = 0; open.length > 0; nth += 1) {
    // One that comes down where another one goes on has to turn before it.
    const ready = open.filter(
      (one) => !open.some((other) => other !== one && one.ends.includes(other.start)),
    );
    let free = Number.NEGATIVE_INFINITY;
    const taken = ready.filter((one) => {
      if (one.low <= free + 1) return false;
      free = one.high;
      return true;
    });
    if (taken.length === 0) throw new NoRoom("two lines wait for each other");
    for (const { trunk } of taken) tracks.set(trunk, nth);
    open = open.filter((one) => !taken.includes(one));
  }
  return tracks;
}

const isMark = (head: Head): boolean => head === "x" || head === "o";

const piece = (
  kind: Piece["kind"],
  node: FlowNode | null,
  lines: readonly string[],
  main: number,
  cross: number,
): Piece => ({ kind, node, lines, main, cross, at: 0, out: [], in: [] });

function gateOf({ kind, cross }: Piece, nth: number, count: number): number {
  if (kind !== "box") return Math.floor((cross - 1) / 2);
  return 1 + Math.floor(((2 * nth + 1) * (cross - 2)) / (2 * count));
}

const turned = ({ from, to, tail, head, ...edge }: FlowEdge): FlowEdge => ({
  ...edge,
  ...{ from: to, to: from, tail: head, head: tail },
});

/** Every edge in one way: one that would close a circle is turned round. */
function forward(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): FlowEdge[] {
  const seen = new Map<string, "open" | "done">();
  const back = new Set<FlowEdge>();
  const visit = (id: string): void => {
    seen.set(id, "open");
    for (const edge of edges) {
      if (edge.from !== id) continue;
      const there = seen.get(edge.to);
      if (there === "open") back.add(edge);
      else if (there === undefined) visit(edge.to);
    }
    seen.set(id, "done");
  };
  for (const { id } of nodes) if (!seen.has(id)) visit(id);
  return edges.map((edge) => (back.has(edge) ? turned(edge) : edge));
}

/** How far each node is from the beginning. One without a beginning of its own stands right before the first that it leads to. */
function levelsOf(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): Map<string, number> {
  const levels = new Map<string, number>();
  const level = (id: string): number => {
    const known = levels.get(id);
    if (known !== undefined) return known;
    const before = edges.filter(({ to }) => to === id).map(({ from }) => level(from) + 1);
    const own = Math.max(0, ...before);
    levels.set(id, own);
    return own;
  };
  for (const { id } of nodes) level(id);
  for (const { id } of nodes) {
    if (edges.some(({ to }) => to === id)) continue;
    const next = edges.filter(({ from }) => from === id).map(({ to }) => levels.get(to) ?? 1);
    if (next.length > 0) levels.set(id, Math.min(...next) - 1);
  }
  return levels;
}

const mean = (numbers: readonly number[], otherwise: number): number =>
  numbers.length === 0 ? otherwise : numbers.reduce((sum, one) => sum + one, 0) / numbers.length;

function middle(numbers: readonly number[], otherwise: number): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  const [low, high] = [sorted[(sorted.length - 1) >> 1], sorted[sorted.length >> 1]];
  return low === undefined || high === undefined ? otherwise : (low + high) / 2;
}

function crossings(rows: readonly (readonly Piece[])[]): number {
  let count = 0;
  for (const [nth, row] of rows.entries()) {
    const at = new Map((rows[nth + 1] ?? []).map((one, place) => [one, place]));
    const lines = row.flatMap((one, from) =>
      one.out.flatMap(({ to }) => to.map((a) => [from, at.get(a.piece) ?? 0] as const)),
    );
    for (const [k, [a, b]] of lines.entries())
      for (const [c, d] of lines.slice(k + 1)) if ((a - c) * (b - d) < 0) count += 1;
  }
  return count;
}

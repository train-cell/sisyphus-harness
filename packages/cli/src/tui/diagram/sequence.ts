/** Reads and draws a sequence diagram of Mermaid: who takes part stands side by side, and time goes down. */
import { broken } from "../../art/card.ts";
import { cells, lettersOf } from "../../show/look.ts";
import { wordsOf } from "./flow-read.ts";

interface Message {
  readonly kind: "message";
  readonly from: number;
  readonly to: number;
  readonly words: string;
  readonly isDotted: boolean;
  /** Empty: a line without a head. */
  readonly head: "" | ">" | "x";
}
interface Note {
  readonly kind: "note";
  readonly first: number;
  readonly last: number;
  readonly side: "over" | "left" | "right";
  readonly words: string;
}
/** The beginning, a part or the end of a frame, such as `loop` or `alt`. */
interface Frame {
  readonly kind: "frame";
  readonly words: string;
}
export interface Sequence {
  readonly title: string;
  readonly people: readonly string[];
  readonly steps: readonly (Message | Note | Frame)[];
}

const MOST_PEOPLE = 12;
const MOST_STEPS = 150;
const WHO = String.raw`[\p{L}\p{N}_](?:[^\n:;,+<>()-]|-(?![->x)]))*?`;
const PERSON = new RegExp(`^(?:participant|actor)\\s+(${WHO})(?:\\s+as\\s+(.+))?$`, "u");
const MESSAGE = new RegExp(
  `^(${WHO})\\s*(--?)(>>|>|x|\\))\\s*[+-]?\\s*(${WHO})\\s*:\\s*(.*)$`,
  "u",
);
const NOTE = new RegExp(
  `^note\\s+(over|left of|right of)\\s+(${WHO})(?:\\s*,\\s*(${WHO}))?\\s*:\\s*(.*)$`,
  "iu",
);
const FRAME = /^(loop|alt|opt|par|critical|break|rect|else|and|option)\b\s*(.*)$/;
const BEGINS = new Set(["loop", "alt", "opt", "par", "critical", "break", "rect"]);
/** They say how long somebody is at work, or give a color. Neither is drawn. */
const UNSEEN = /^(?:activate|deactivate)\s/;

/** Null: it is no sequence, or a part of it is not known here. */
export function readSequence(source: string): Sequence | null {
  const [first, ...lines] = source
    .split("\n")
    .map((line) => line.trim().replace(/;$/, ""))
    .filter((line) => line !== "" && !line.startsWith("%%"));
  if (first !== "sequenceDiagram") return null;
  const people = new Map<string, { readonly nth: number; name: string }>();
  const steps: Sequence["steps"][number][] = [];
  const open: string[] = [];
  let title = "";
  let count: number | null = null;
  const who = (id: string): number => {
    const known = people.get(id) ?? { nth: people.size, name: wordsOf(id) };
    people.set(id, known);
    return known.nth;
  };
  for (const line of lines) {
    if (UNSEEN.test(line)) continue;
    if (line === "autonumber") {
      count = 0;
      continue;
    }
    const named = /^title:?\s+(.+)$/.exec(line);
    if (named !== null) {
      title = wordsOf(named[1] ?? "");
      continue;
    }
    const [, id = "", name] = PERSON.exec(line) ?? [];
    if (id !== "") {
      who(id);
      const person = people.get(id);
      if (name !== undefined && person !== undefined) person.name = wordsOf(name);
      continue;
    }
    if (line === "end") {
      const begun = open.pop();
      if (begun === undefined) return null;
      // A frame that only gives a color.
      if (begun !== "rect") steps.push({ kind: "frame", words: `end of ${begun}` });
      continue;
    }
    const frame = FRAME.exec(line);
    if (frame !== null) {
      const [, word = "", words = ""] = frame;
      if (BEGINS.has(word)) open.push(word);
      else if (open.length === 0) return null;
      if (word !== "rect")
        steps.push({
          kind: "frame",
          words: `${word} ${wordsOf(words)}`.replaceAll("\n", " ").trim(),
        });
      continue;
    }
    const note = NOTE.exec(line);
    if (note !== null) {
      const [, where = "", one = "", other = one, words = ""] = note;
      const [a, b] = [who(one), who(other)];
      const side = where.toLowerCase().split(" ")[0] as Note["side"];
      const [low, high] = [Math.min(a, b), Math.max(a, b)];
      steps.push({ kind: "note", first: low, last: high, side, words: wordsOf(words) });
      continue;
    }
    const message = MESSAGE.exec(line);
    if (message === null) return null;
    const [, from = "", way = "", head = "", to = "", words = ""] = message;
    if (count !== null) count += 1;
    steps.push({
      ...{ kind: "message", from: who(from), to: who(to), isDotted: way === "--" },
      ...{ head: head === "x" ? "x" : head === ">" ? "" : ">" },
      words: count === null ? wordsOf(words) : `${count}. ${wordsOf(words)}`,
    });
  }
  if (open.length > 0 || people.size === 0) return null;
  if (people.size > MOST_PEOPLE || steps.length > MOST_STEPS) return null;
  return { title, people: [...people.values()].map(({ name }) => name), steps };
}

const NAMES = [18, 12, 8];
const WORDS = [44, 32, 24, 18, 13];
const LEAST_APART = 6;
/** What stands around the words of a frame. */
const AROUND = 6;

/** Null: it does not fit into this width. */
export function drawSequence(sequence: Sequence, width: number): string[] | null {
  for (const words of WORDS)
    for (const names of NAMES) {
      const plan = planOf(sequence, names, words);
      if (plan.width <= width)
        return drawn(sequence, { ...plan, width: roomOf(sequence, plan.width, width) });
    }
  return null;
}

/** People who stand close together leave little room, and the words of a frame can have what is free beside them. */
const roomOf = ({ steps }: Sequence, least: number, most: number): number =>
  Math.min(
    most,
    Math.max(
      least,
      ...steps.flatMap((step) => (step.kind === "frame" ? [cells(step.words) + AROUND] : [])),
    ),
  );

interface Plan {
  readonly heads: readonly (readonly string[])[];
  /** The column of the line of each one. */
  readonly at: readonly number[];
  readonly width: number;
  readonly words: number;
}

function planOf({ people, steps }: Sequence, names: number, words: number): Plan {
  const heads = people.map((name) => broken(name === "" ? " " : name, names));
  const half = heads.map((lines) => Math.ceil((Math.max(...lines.map(cells)) + 4) / 2));
  /** The free columns before the first one, between two, and behind the last one. */
  const room = Array.from({ length: people.length + 1 }, (_, nth) => {
    const [left = 0, right = 0] = [half[nth - 1], half[nth]];
    return nth === 0
      ? right
      : nth === people.length
        ? left
        : Math.max(LEAST_APART, left + right + 1);
  });
  const needs = (from: number, to: number, columns: number) => {
    const have = room.slice(from, to).reduce((sum, one) => sum + one, 0);
    for (let more = columns - have, nth = from; more > 0; nth += 1) {
      const part = Math.ceil(more / (to - nth));
      room[nth] = (room[nth] ?? 0) + part;
      more -= part;
    }
  };
  const wide = (text: string) => Math.max(0, ...broken(text, words).map(cells));
  // The short ways first: a long one may fit then already.
  const spans = steps.flatMap((step): [number, number, number][] => {
    if (step.kind === "frame") return [];
    const size = wide(step.words);
    if (step.kind === "message") {
      const [low, high] = [Math.min(step.from, step.to), Math.max(step.from, step.to)];
      return [low === high ? [low + 1, low + 2, size + 6] : [low + 1, high + 1, size + 3]];
    }
    if (step.side === "left") return [[step.first, step.first + 1, size + 6]];
    if (step.side === "right" || step.first === step.last)
      return step.side === "right"
        ? [[step.last + 1, step.last + 2, size + 6]]
        : [
            [step.first, step.first + 1, Math.ceil(size / 2) + 4],
            [step.first + 1, step.first + 2, Math.ceil(size / 2) + 4],
          ];
    return [[step.first + 1, step.last + 1, size]];
  });
  spans.sort(([a, b], [c, d]) => b - a - (d - c));
  for (const [from, to, columns] of spans) needs(from, to, columns);
  const at: number[] = [];
  let sum = 0;
  for (const one of room.slice(0, -1)) {
    sum += one;
    at.push(sum);
  }
  return { heads, at, width: sum + (room.at(-1) ?? 0) + 1, words };
}

function drawn({ title, steps }: Sequence, { heads, at, width, words }: Plan): string[] {
  const lines: string[] = title === "" ? [] : [...broken(title, width), ""];
  const most = Math.max(...heads.map((one) => one.length));
  for (let nth = -1; nth <= most; nth += 1) {
    const row = new Row(width);
    for (const [who, names] of heads.entries()) {
      const size = Math.max(...names.map(cells)) + 2;
      const from = (at[who] ?? 0) - Math.ceil(size / 2);
      if (nth === -1) row.put(from, `┌${"─".repeat(size)}┐`);
      else if (nth === most) {
        row.put(from, `└${"─".repeat(size)}┘`);
        row.put(at[who] ?? 0, "┬");
      } else row.put(from, `│${centered(names[nth] ?? "", size)}│`);
    }
    lines.push(row.text);
  }
  const alive = () => {
    const row = new Row(width);
    for (const column of at) row.put(column, "│");
    return row;
  };
  const put = (from: number, text: string) => {
    const row = alive();
    row.put(from, text);
    lines.push(row.text);
  };
  for (const step of steps) {
    if (step.kind === "frame") {
      const [first = "", ...more] = broken(step.words, Math.max(2, width - AROUND));
      const rest = "─".repeat(Math.max(0, width - cells(first) - 4));
      lines.push(alive().text, `── ${first} ${rest}`, ...more.map((line) => `   ${line}`));
      continue;
    }
    lines.push(alive().text);
    const [a, b] = step.kind === "note" ? [step.first, step.last] : [step.from, step.to];
    const [low, high] = [at[Math.min(a, b)] ?? 0, at[Math.max(a, b)] ?? 0];
    // A long way has room for longer lines than the narrowest one.
    const isBeside = step.kind === "note" && step.side !== "over";
    const said = broken(step.words, isBeside ? words : Math.max(words, high - low - 3)).filter(
      (line, _, all) => line !== "" || all.length > 1,
    );
    if (step.kind === "note") {
      const size = Math.max(0, ...said.map(cells)) + 2;
      const span = Math.max(size, isBeside || low === high ? 0 : high - low + 1);
      const over = Math.floor((low + high - span) / 2);
      const from = step.side === "left" ? low - span - 3 : step.side === "right" ? high + 2 : over;
      put(from, `┌${"┄".repeat(span)}┐`);
      for (const line of said) put(from, `┆${centered(line, span)}┆`);
      put(from, `└${"┄".repeat(span)}┘`);
      continue;
    }
    const [from, to] = [at[step.from] ?? 0, at[step.to] ?? 0];
    const dash = step.isDotted ? "┄" : "─";
    if (from === to) {
      const back = step.head === "" ? dash : step.head === "x" ? "x" : "◀";
      const [first = "", ...more] = said;
      put(from, `├${dash}${dash}┐ ${first}`);
      for (const one of more) put(from, `│  │ ${one}`);
      put(from, `│${back}${dash}┘`);
      continue;
    }
    for (const line of said) put(low + 1, centered(line, high - low - 1));
    const row = alive();
    for (let column = low + 1; column < high; column += 1)
      row.put(column, at.includes(column) ? "┼" : dash);
    row.put(from, to > from ? "├" : "┤");
    const head = step.head === "x" ? "x" : to > from ? "▶" : "◀";
    if (step.head === "") row.put(to, to > from ? "┤" : "├");
    else row.put(to > from ? to - 1 : to + 1, head);
    lines.push(row.text);
  }
  lines.push(alive().text);
  return lines.map((line) => line.trimEnd());
}

const centered = (text: string, width: number): string => {
  const free = Math.max(0, width - cells(text));
  const before = Math.floor(free / 2);
  return `${" ".repeat(before)}${text}${" ".repeat(free - before)}`;
};

/** One line. What is written later stands over what was there. */
class Row {
  readonly #signs: string[];

  constructor(width: number) {
    this.#signs = Array.from({ length: width }, () => " ");
  }

  put(at: number, text: string): void {
    let place = at;
    for (const letter of lettersOf(text, this.#signs.length)) {
      const size = cells(letter);
      for (let part = 0; part < size; part += 1)
        this.#signs[place + part] = part === 0 ? letter : "";
      place += size;
    }
  }

  get text(): string {
    return this.#signs.join("");
  }
}

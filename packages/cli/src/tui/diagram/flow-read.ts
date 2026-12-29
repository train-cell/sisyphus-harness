/** Reads the usual form of a flowchart of Mermaid. Null: a part of it is not known here, and then nothing of it is drawn. */
import { asSigns } from "../signs.ts";

export type Sides = "plain" | "round" | "asks" | "double";
export interface FlowNode {
  readonly id: string;
  text: string;
  sides: Sides;
}
export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly isDotted: boolean;
  /** What stands at its two ends. */
  readonly tail: Head;
  readonly head: Head;
}
export type Head = "" | ">" | "x" | "o";
export interface Flow {
  /** Down, up, to the right, to the left. */
  readonly way: "TB" | "BT" | "LR" | "RL";
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
}

const MOST_NODES = 60;
const MOST_EDGES = 120;
const HEADER = /^(?:graph|flowchart)(?:[ \t]+(TB|TD|BT|LR|RL))?[ \t]*;?$/;
/** Colors, which are not drawn. */
const LOOKS = /^(?:classDef|class|style|linkStyle)\s/;
const NAME = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/uy;
const CLASS = /:::[\w-]+/y;
/** The longer beginnings first. */
const SHAPES: readonly (readonly [open: string, close: string, sides: Sides])[] = [
  ["(((", ")))", "round"],
  ["((", "))", "round"],
  ["([", "])", "round"],
  ["[(", ")]", "round"],
  ["[[", "]]", "double"],
  ["{{", "}}", "asks"],
  ["[", "]", "plain"],
  ["(", ")", "round"],
  ["{", "}", "asks"],
];
/** With its words between two bars behind it, or without. */
const EDGE =
  /([<xo])?(-{2,}(?=[>xo])|-{3,}|={2,}(?=[>xo])|={3,}|-\.+-)([>xo])?(?:\s*\|([^|]*)\|)?/y;
/** With its words in the middle of the line. */
const SPOKEN = /([<xo])?(--|==|-\.)(.+?)(-{2,}|={2,}|\.+-)([>xo])?/y;

export function readFlow(source: string): Flow | null {
  const [first = "", ...lines] = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("%%"));
  const header = HEADER.exec(first);
  if (header === null) return null;
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  for (const line of lines)
    if (!LOOKS.test(line) && !new Reader(line, nodes, edges).understands()) return null;
  if (nodes.size === 0 || nodes.size > MOST_NODES) return null;
  const way = (header[1] ?? "TB").replace("TD", "TB") as Flow["way"];
  return { way, nodes: [...nodes.values()], edges };
}

/** One line: nodes, and between them edges. */
class Reader {
  readonly #line: string;
  readonly #nodes: Map<string, FlowNode>;
  readonly #edges: FlowEdge[];
  #at = 0;

  constructor(line: string, nodes: Map<string, FlowNode>, edges: FlowEdge[]) {
    this.#line = line;
    this.#nodes = nodes;
    this.#edges = edges;
  }

  understands(): boolean {
    while (this.#rest() !== "") {
      let before = this.#group();
      if (before === null) return false;
      for (let edge = this.#edge(); edge !== null; edge = this.#edge()) {
        const next = this.#group();
        if (next === null) return false;
        // Before they are made: each node of a group leads to each one of the next group.
        if (this.#edges.length + before.length * next.length > MOST_EDGES) return false;
        for (const from of before) for (const to of next) this.#edges.push({ from, to, ...edge });
        before = next;
      }
      if (this.#rest() !== "" && !this.#has(";")) return false;
    }
    return true;
  }

  #rest(): string {
    while (/\s/.test(this.#line[this.#at] ?? "")) this.#at += 1;
    return this.#line.slice(this.#at);
  }

  #has(sign: string): boolean {
    const is = this.#rest().startsWith(sign);
    if (is) this.#at += sign.length;
    return is;
  }

  #match(form: RegExp): RegExpExecArray | null {
    this.#rest();
    form.lastIndex = this.#at;
    const found = form.exec(this.#line);
    if (found !== null) this.#at = form.lastIndex;
    return found;
  }

  /** `A & B` are two at once. */
  #group(): readonly string[] | null {
    const ids: string[] = [];
    do {
      const id = this.#node();
      if (id === null) return null;
      ids.push(id);
    } while (this.#has("&"));
    return ids;
  }

  #node(): string | null {
    const id = this.#match(NAME)?.[0];
    // `subgraph` and `end` are the words of a form that is not drawn here.
    if (id === undefined || /^(?:subgraph|end|direction|click)$/.test(id)) return null;
    const node = this.#nodes.get(id) ?? { id, text: id, sides: "plain" };
    this.#nodes.set(id, node);
    for (const [open, close, sides] of SHAPES) {
      if (!this.#line.startsWith(open, this.#at)) continue;
      this.#at += open.length;
      const text = this.#until(close);
      if (text === null) return null;
      node.text = text;
      node.sides = sides;
      break;
    }
    this.#match(CLASS);
    return id;
  }

  /** The words of a node up to the end of its shape. In quotation marks they can have any sign. */
  #until(close: string): string | null {
    const isQuoted = this.#has('"');
    const end = this.#line.indexOf(isQuoted ? `"${close}` : close, this.#at);
    if (end < 0) return null;
    const text = this.#line.slice(this.#at, end);
    this.#at = end + close.length + (isQuoted ? 1 : 0);
    // Another shape within this one: it was read wrongly.
    return !isQuoted && /[[\](){}"]/.test(text) ? null : wordsOf(text);
  }

  #edge(): Omit<FlowEdge, "from" | "to"> | null {
    const plain = this.#match(EDGE);
    const [, tail, line = "", head, label = ""] = plain ?? [];
    if (plain !== null) return edgeOf(tail, line, head, label);
    const spoken = this.#match(SPOKEN);
    if (spoken === null) return null;
    const [, start, begin = "", words = "", , end] = spoken;
    return edgeOf(start, begin, end, words);
  }
}

const edgeOf = (
  tail: string | undefined,
  line: string,
  head: string | undefined,
  label: string,
): Omit<FlowEdge, "from" | "to"> => ({
  ...{ tail: (tail?.replace("<", ">") ?? "") as Head, head: (head ?? "") as Head },
  ...{ label: wordsOf(label.trim().replace(/^"(.*)"$/, "$1")), isDotted: line.includes(".") },
});

const NAMED: Readonly<Record<string, string>> = {
  quot: '"',
  amp: "&",
  lt: "<",
  gt: ">",
};
/** What Mermaid shows for these words, and no sign that a terminal would obey. */
export const wordsOf = (text: string): string =>
  text
    .replaceAll(/<br\s*\/?>|\\n/gi, "\n")
    .replaceAll(/[#&](quot|amp|lt|gt);/g, (_, name: string) => NAMED[name] ?? "")
    .split("\n")
    .map((line) => asSigns(line).trim())
    .join("\n");

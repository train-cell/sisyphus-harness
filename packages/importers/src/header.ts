/**
 * The head of a Markdown file between two lines of `---`, as skills and commands have it. It reads the simple part of YAML
 * that these files use: a word, a colon and one text or a list of texts. Whatever else stands there is left alone.
 */

export interface Headed {
  readonly head: ReadonlyMap<string, string | readonly string[]>;
  readonly body: string;
  /** The lines between the two of `---` as they are written, for whoever has to say that one of them does not count. */
  readonly lines: readonly string[];
}

export function headed(text: string): Headed {
  const found = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (found === null) return { head: new Map(), body: text, lines: [] };
  const lines = (found[1] ?? "").split(/\r?\n/);
  return { head: membersOf(lines), body: text.slice(found[0].length), lines };
}

function membersOf(lines: readonly string[]): Map<string, string | string[]> {
  const members = new Map<string, string | string[]>();
  for (let at = 0; at < lines.length; at += 1) {
    const [, name, rest = ""] = /^([\w-]+):(?:[ \t]+(.*?))?[ \t]*$/.exec(lines[at] ?? "") ?? [];
    if (name === undefined) continue;
    const below: string[] = [];
    while (at + 1 < lines.length && /^(?:[ \t]|- |-$|$)/.test(lines[at + 1] ?? "")) {
      at += 1;
      below.push(lines[at] ?? "");
    }
    members.set(name, memberOf(rest, below));
  }
  return members;
}

function memberOf(rest: string, below: readonly string[]): string | string[] {
  const block = /^([|>])[+-]?\d?$/.exec(rest);
  if (block !== null) {
    const step = Math.min(...below.filter((line) => line.trim() !== "").map(indentOf), 100);
    const lines = below.map((line) => line.slice(step));
    return (block[1] === "|" ? lines.join("\n") : folds(lines)).trim();
  }
  if (rest === "") {
    const items = below.flatMap((line) => {
      const item = /^[ \t]*-[ \t]+(.*?)[ \t]*$/.exec(line)?.[1];
      return item === undefined ? [] : [plain(item)];
    });
    return items.length > 0 ? items : "";
  }
  const list = /^\[(.*)\]$/.exec(rest)?.[1];
  if (list !== undefined) return piecesOf(list).map(plain);
  return plain([rest, ...below.map((line) => line.trim())].join(" ").trim());
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
/** Lines that belong together become one; an empty line stays the end of a paragraph. */
const folds = (lines: readonly string[]): string =>
  lines
    .join("\n")
    .split(/\n{2,}/)
    .map((part) => part.replaceAll("\n", " "))
    .join("\n");

/** The parts of a list between commas, but not between those inside quotes. */
const piecesOf = (list: string): string[] =>
  (list.match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? [])
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "");

function plain(value: string): string {
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      // intentionally ignored: YAML has more signs behind a backslash than JSON; the text then stays as it is written
      return value.slice(1, -1);
    }
  }
  if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  return value.replace(/[ \t]+#.*$/, "");
}

/** A member that has to be one text. */
export function textOf(head: Headed["head"], name: string): string {
  const value = head.get(name) ?? "";
  return typeof value === "string" ? value : value.join(", ");
}

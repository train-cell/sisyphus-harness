/**
 * How the model points at a place in a file (plan §7.5). `read` shows each line behind a mark, and `edit` takes the marks back.
 * The form here uses line numbers, and the digest of the file says that the numbers are still true. The other forms are in
 * `code-intel/formats.ts`, and the profile of a model picks one.
 */
import type { Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import { linesOf, type TextFile } from "./text-file.ts";

/** Lines from `from` to `to`, counted from 1, both of them included. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

/** A line as the model reads it: `mark|text`. */
export interface ShownLine {
  readonly mark: string;
  readonly text: string;
}

export interface Edited {
  readonly text: string;
  /** The new lines and their neighbours, as `read` would show them then. */
  readonly near: readonly ShownLine[];
  /** What was done in another way than it was asked for. */
  readonly remarks?: readonly string[];
}

export interface EditFormat {
  readonly name: string;
  /** What a mark is, for the description of `read`. */
  readonly shows: string;
  /** Whether a mark is more than the number of its line. Then a script needs the marks too. */
  readonly hasOwnMarks: boolean;
  /** For the description of `edit`. */
  readonly how: string;
  /** The arguments of `edit` beside `path`: the members of a JSON schema, and which of them are needed. */
  readonly properties: { readonly [name: string]: object };
  readonly required: readonly string[];
  /** What a model that gave arguments of another form should give (`ToolShape.explains`). */
  readonly explains?: (values: Values) => string | null;
  /** Some lines of this version of a file, with everything that the model needs to point at them. */
  lines(
    file: TextFile,
    range: LineRange,
    signal: AbortSignal,
  ): readonly ShownLine[] | Promise<readonly ShownLine[]>;
  /** The new text. Throws before anything is written when the edit was made for another content or does not fit. */
  apply(file: TextFile, values: Values, signal: AbortSignal): Edited | Promise<Edited>;
}

/** Lines before and after a change that go back with the answer. */
const NEAR = 2;

/** The part of a digest that the model carries around. It notices a change; it is no protection against an attack. */
export const SHORT_DIGEST = 12;
export const shortDigest = (sha256: string): string => sha256.slice(0, SHORT_DIGEST);

interface Change {
  /** The first line that goes. */
  readonly from: number;
  /** The last line that goes. One before `from` when nothing goes. */
  readonly to: number;
  readonly lines: readonly string[];
}

export const lineNumbers = {
  name: "lines",
  shows: "line numbers",
  hasOwnMarks: false,
  how: "Give the digest that read showed. from and to are the old line numbers, both included; without to it is one line. after adds lines below a line (0: at the top). text is whole lines; an empty text deletes. All edits of a call use the numbers from before it.",
  properties: {
    digest: { type: "string" },
    edits: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        type: "object",
        properties: {
          from: { type: "integer", minimum: 1 },
          to: { type: "integer", minimum: 1 },
          after: { type: "integer", minimum: 0 },
          text: { type: "string" },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
  },
  required: ["digest", "edits"],
  lines(file: Pick<TextFile, "text">, range: LineRange): ShownLine[] {
    return numbered(file.text, range);
  },
  apply(file: TextFile, values: Values): Edited {
    mustBeFor(file, values.digest);
    const lines = linesOf(file.text);
    const edits = values.edits as readonly Values[];
    const changes = edits.map((edit) => changeOf(edit, lines.length));
    changes.sort((a, b) => a.from - b.from || a.to - b.to);
    changes.forEach((change, index) => {
      const before = changes[index - 1];
      // Two changes at one place have no order that the model could have meant.
      const clash =
        before !== undefined && (change.from <= before.to || change.from === before.from);
      if (clash) throw wrong(`two edits touch line ${change.from}. Put them into one.`);
    });
    return inPlace(file, changes);
  },
} satisfies EditFormat;

function numbered(text: string, { from, to }: LineRange): ShownLine[] {
  const lines = linesOf(text).slice(from - 1, to);
  return lines.map((line, index) => ({ mark: String(from + index), text: line }));
}

export const DIGEST_IS = `digest is the ${SHORT_DIGEST} signs after the word digest in what read gave`;

/** Refuses an edit that was made for another content. What is no digest at all is another mistake: reading again would not help. */
export function mustBeFor(file: TextFile, digest: unknown): void {
  if (isDigestOf(digest, file.sha256)) return;
  if (typeof digest === "string" && /[^0-9a-f]/.test(digest)) throw wrong(`${DIGEST_IS}.`);
  const text = `The digest is not the one of ${file.place.relative} as it is now. Nothing was written. Read it again.`;
  throw new ToolError("ERR_STALE_BASE", text, "none");
}

export function isDigestOf(given: unknown, sha256: string): boolean {
  return typeof given === "string" && given.length >= SHORT_DIGEST && sha256.startsWith(given);
}

function changeOf(edit: Values, count: number): Change {
  const { from, to, after, text } = edit;
  const lines = linesOf(String(text));
  if (typeof after === "number") {
    if (from !== undefined || to !== undefined)
      throw wrong("after stands alone, without from and to.");
    if (after > count) throw wrong(`there is no line ${after}. The file has ${count}.`);
    if (lines.length === 0) throw wrong("an empty text adds nothing.");
    return { from: after + 1, to: after, lines };
  }
  if (typeof from !== "number") throw wrong("each edit needs from or after.");
  if (from < 1) throw wrong(`there is no line ${from}. The first one is 1.`);
  const end = typeof to === "number" ? to : from;
  if (end < from) throw wrong(`to (${end}) is before from (${from}).`);
  if (end > count) throw wrong(`there is no line ${end}. The file has ${count}.`);
  return { from, to: end, lines };
}

export const wrong = (why: string) =>
  new ToolError("ERR_EDIT_INVALID", `Nothing was written: ${why}`, "none");

/** The new text. What no edit names stays letter by letter, also the ends of its lines. */
function inPlace(file: TextFile, changes: readonly Change[]): Edited {
  const old = file.text === "" ? [] : file.text.split(/(?<=\n)/);
  const out: string[] = [];
  const add = (line: string) => {
    // The last line of a file may have no end. It gets one when something comes after it.
    const before = out.at(-1);
    if (before !== undefined && !before.endsWith("\n")) out[out.length - 1] = before + file.lineEnd;
    out.push(line);
  };
  let next = 1;
  let first = 0;
  let last = 0;
  for (const change of changes) {
    old.slice(next - 1, change.from - 1).forEach(add);
    if (first === 0) first = out.length + 1;
    for (const line of change.lines) add(line + file.lineEnd);
    last = out.length;
    next = change.to + 1;
  }
  const rest = old.slice(next - 1);
  rest.forEach(add);
  const text = out.join("");
  // A file without an end after its last line stays one.
  const wasOpen = file.text !== "" && !file.text.endsWith("\n");
  const isOpen = wasOpen && rest.length === 0 && last === out.length && text.endsWith(file.lineEnd);
  const whole = isOpen ? text.slice(0, -file.lineEnd.length) : text;
  return {
    text: whole,
    near: numbered(whole, { from: Math.max(1, first - NEAR), to: last + NEAR }),
  };
}

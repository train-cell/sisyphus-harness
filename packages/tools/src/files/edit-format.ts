/**
 * How the model points at a place in a file (plan §7.5). `read` shows the text in this form, and `edit` takes it back. The
 * form here uses line numbers, and the digest of the file says that the numbers are still true. Anchors are another form
 * behind the same interface, and the profile of a model picks one.
 */
import type { Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import type { TextFile } from "./text-file.ts";
import { linesOf } from "./text-file.ts";

/** Lines from `from` to `to`, counted from 1, both of them included. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

export interface Edited {
  readonly text: string;
  /** Where the new lines are now, for the answer. */
  readonly changed: LineRange;
}

export interface EditFormat {
  readonly name: string;
  /** For the description of `edit`. */
  readonly how: string;
  /** The arguments of `edit` beside `path`: the members of a JSON schema, and which of them are needed. */
  readonly properties: { readonly [name: string]: object };
  readonly required: readonly string[];
  /** Lines as the model reads them, with everything that it needs to point at them. */
  show(file: Pick<TextFile, "sha256">, lines: readonly string[], range: LineRange): string;
  /** The new text. Throws before anything is written when the edit was made for another content or does not fit. */
  apply(file: TextFile, values: Values): Edited;
}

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

export const lineNumbers: EditFormat = {
  name: "lines",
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
  show(file, lines, range) {
    const head = `digest ${shortDigest(file.sha256)}`;
    const width = lines.slice(range.from - 1, range.to);
    return [head, ...width.map((line, index) => `${range.from + index}|${line}`)].join("\n");
  },
  apply(file, values) {
    if (!isDigestOf(values.digest, file.sha256)) {
      const text = `The digest is not the one of ${file.place.relative} as it is now. Nothing was written. Read it again.`;
      throw new ToolError("ERR_STALE_BASE", text, "none");
    }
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
};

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
  const end = typeof to === "number" ? to : from;
  if (end < from) throw wrong(`to (${end}) is before from (${from}).`);
  if (end > count) throw wrong(`there is no line ${end}. The file has ${count}.`);
  return { from, to: end, lines };
}

const wrong = (why: string) =>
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
  return {
    text: isOpen ? text.slice(0, -file.lineEnd.length) : text,
    changed: { from: first, to: last },
  };
}

/**
 * Edits that the kernel's code program works out (plan §7.5): by anchors, by exact old text, or as a patch. The program says
 * which bytes change. The tool `edit` puts them in place, with the same record and the same last look as every other write.
 */
import type { ContractTypes, JsonValue } from "@harness/protocol";
import type { Values } from "@harness/runtime";
import { codeOf, ToolError } from "../errors.ts";
import {
  DIGEST_IS,
  type Edited,
  type EditFormat,
  lineNumbers,
  mustBeFor,
  type ShownLine,
  wrong,
} from "../files/edit-format.ts";
import { bytesOf, linesOf, sha256Of, type TextFile } from "../files/text-file.ts";
import type { CodeAccess, PatchProposal } from "./access.ts";

type Code = Pick<CodeAccess, "read" | "propose">;
type Given = JsonValue | undefined;
export type FormatName = ContractTypes["ProfileSettings"]["edit_format"];

/** The form that the profile of a model names. */
export function editFormat(name: FormatName, code: Code): EditFormat {
  return { anchored, replace, patch }[name](code);
}

/** The program gives so many lines at once. */
const PIECE = 2_000;
/** Before the number of a line, where there was no anchor. No anchor begins with it. */
const NUMBER = "#";
/** The signs of an anchor. The program knows whether there is a line with it. */
const ANCHOR = /^[0-9a-z]+(?:[+.][0-9a-z@]+)?$/;
const noAnchor = (name: string) =>
  `${name} takes an anchor, the signs before | in what read gave, and never the text of a line. To name a place by its text, give old without from, to and after.`;
/** Refusals that are an answer. Everything else means that the program is not there to answer. */
const REFUSAL = /^ERR_(EDIT_|STALE_|DENIED$|APPROVAL_)/;

/** What belongs to one edit, and what models have put beside the list of them. */
const IN_AN_EDIT = ["from", "to", "after", "old", "text"];

function anchored(code: Code): EditFormat {
  return {
    name: "anchored",
    shows: "an anchor before each line",
    hasOwnMarks: true,
    how: "Give the digest that read showed; edits with old alone need none. from and to are the anchors of the first and the last line; without to it is one line. after adds lines below an anchor (start: at the top). old in place of anchors is exact text that stands in the file once. text is whole lines; an empty text deletes. All edits of a call are for the file as it was read.",
    properties: {
      digest: { type: "string" },
      edits: listOf({ from: string, to: string, after: string, old: string, text: string }, "text"),
    },
    required: ["edits"],
    explains: ({ edits, ...beside }) => {
      const all = (Array.isArray(edits) ? edits : []).filter(
        (edit): edit is Values => typeof edit === "object" && edit !== null && !Array.isArray(edit),
      );
      if (all.some((edit) => !("text" in edit)))
        return "the new lines go into text. to is the anchor of the last old line.";
      if (all.some((edit) => "digest" in edit))
        return "digest stands beside path and edits, not in an edit.";
      return IN_AN_EDIT.some((name) => name in beside)
        ? "from, to, after, old and text stand in an edit of edits."
        : null;
    },
    async lines(file, range, signal) {
      const shown: ShownLine[] = [];
      for (let from = range.from; from <= range.to; from = range.from + shown.length) {
        const count = Math.min(PIECE, range.to - from + 1);
        const got = await code
          .read(file.place.relative, from, count, signal)
          .catch((error: unknown) => {
            if (signal.aborted || REFUSAL.test(codeOf(error, ""))) throw error;
            return null;
          });
        if (got === null) return numbersOf(file, range);
        if (got.sha256 !== file.sha256 || got.lines.length === 0) throw changed(file);
        shown.push(...got.lines.map(({ anchor, text }) => ({ mark: anchor, text })));
      }
      return shown;
    },
    async apply(file, values, signal) {
      const given = values.edits as readonly Values[];
      // Old text that stands in the file once is a place in any version of it. An anchor is one in the version that was read.
      if (values.digest !== undefined) mustBeFor(file, values.digest);
      const edits = await withoutLines(given, file, async (line) => {
        const [shown] = await this.lines(file, { from: line, to: line }, signal);
        return shown?.mark ?? "";
      });
      const marks = edits.flatMap(({ from, to, after }) => [from, to, after]).filter(isText);
      if (values.digest === undefined && marks.length > 0)
        throw wrong(`an anchor needs the digest beside path and edits: ${DIGEST_IS}.`);
      const numbers = marks.filter((mark) => mark.startsWith(NUMBER));
      if (numbers.length > 0) return byNumbers(file, values.digest, edits);
      const parts = edits.map(partOf);
      return edited(
        file,
        await code.propose(file.place.relative, file.sha256, parts, signal),
        true,
      );
    },
  };
}

/** Before the text of a line, as `read` shows it. */
const BAR = "|";
const MARKS = ["from", "to", "after"] as const;
/** The part of an anchor that is made of nothing but the text of its line. The rest says which of several equal lines it is. */
const ofText = (mark: string): string => mark.split(/[+.]/)[0] ?? "";

/**
 * Models copy the whole line that `read` has shown. When its text is the one of this anchor, nothing else can be meant. Any line with this text
 * shows that, so `markOf` asks for one line and not for the whole file. Whether the anchor is still there says the program.
 */
async function withoutLines(
  edits: readonly Values[],
  file: TextFile,
  markOf: (line: number) => Promise<string>,
): Promise<readonly Values[]> {
  if (!edits.some((edit) => MARKS.some((name) => String(edit[name] ?? "").includes(BAR))))
    return edits;
  const lines = linesOf(file.text);
  const known = new Map<string, string>();
  const isOf = async (mark: string, line: string): Promise<boolean> => {
    if (mark.startsWith(NUMBER)) return lines[Number(mark.slice(NUMBER.length)) - 1] === line;
    const shown = known.get(line) ?? ofText(await markOf(lines.indexOf(line) + 1));
    known.set(line, shown);
    // The program does not answer now, so it is the one that says so, and not a line that fits.
    if (shown.startsWith(NUMBER)) return true;
    const own = ofText(mark);
    return shown !== "" && (shown.startsWith(own) || own.startsWith(shown));
  };
  const short = async (name: string, given: Given): Promise<Given> => {
    const at = isText(given) ? given.indexOf(BAR) : -1;
    if (!isText(given) || at < 0) return given;
    const [mark, text] = [given.slice(0, at), given.slice(at + BAR.length).trimEnd()];
    // The text of a line can have this sign too, and then there is no anchor at all.
    if (!ANCHOR.test(mark) && !/^#\d{1,9}$/.test(mark)) return given;
    // Lines that differ only in the spaces at their end have different anchors.
    for (const line of new Set(lines.filter((one) => one.trimEnd() === text)))
      if (await isOf(mark, line)) return mark;
    throw wrong(
      `${name} has an anchor and the text of another line. Give only the signs before |, or read the file again.`,
    );
  };
  const all: Values[] = [];
  for (const edit of edits) {
    const own: Values = {};
    for (const name of MARKS) if (name in edit) own[name] = (await short(name, edit[name])) ?? null;
    all.push({ ...edit, ...own });
  }
  return all;
}

/** What `read` shows while the program does not answer: the number of each line. The digest says that they are still true. */
const numbersOf = (file: TextFile, range: { from: number; to: number }): ShownLine[] =>
  lineNumbers.lines(file, range).map(({ mark, text }) => ({ mark: NUMBER + mark, text }));

function byNumbers(file: TextFile, digest: Given, edits: readonly Values[]): Edited {
  const number = (mark: Given) => {
    const found = isText(mark) ? /^(?:#(\d{1,9})|(start))$/.exec(mark) : null;
    if (found === null)
      throw wrong("the marks of one call are all of one kind. Read the file again.");
    return found[2] === undefined ? Number(found[1]) : 0;
  };
  const same = edits.map(({ from, to, after, old, text = null }) => {
    if (old !== undefined) throw wrong("old text and the numbers of lines do not go together.");
    return {
      text,
      ...(from === undefined ? {} : { from: number(from) }),
      ...(to === undefined ? {} : { to: number(to) }),
      ...(after === undefined ? {} : { after: number(after) }),
    };
  });
  const { text, near } = lineNumbers.apply(file, { digest: digest ?? null, edits: same });
  return { text, near: near.map((line) => ({ ...line, mark: NUMBER + line.mark })) };
}

/** One edit as the program reads it. */
function partOf({ from, to, after, old, text = "" }: Values): JsonValue {
  const places = [from, after, old].filter((place) => place !== undefined).length;
  if (places !== 1) throw wrong("each edit needs one of from, after and old.");
  if (to !== undefined && from === undefined) throw wrong("to needs a from.");
  for (const [name, mark] of Object.entries({ from, to, after }))
    if (isText(mark) && !ANCHOR.test(mark.trim())) throw wrong(noAnchor(name));
  if (after !== undefined) {
    if (text === "") throw wrong("an empty text adds nothing.");
    return { op: "insert_after", at: after, text };
  }
  if (old !== undefined) return { op: "replace_text", old, new: text };
  const place = { from: from ?? "", ...(to === undefined ? {} : { to }) };
  return text === "" ? { op: "delete", ...place } : { op: "replace", ...place, text };
}

function replace(code: Code): EditFormat {
  return {
    ...lineNumbers,
    name: "replace",
    how: "old is exact text of the file, with its spaces, and text takes its place. old has to stand in the file once, or times times. An empty text deletes. All edits of a call are for the file as it was read. With the digest that read showed, a file that somebody changed meanwhile is refused.",
    properties: {
      digest: string,
      edits: listOf(
        { old: string, text: string, times: { type: "integer", minimum: 1 } },
        "old",
        "text",
      ),
    },
    required: ["edits"],
    async apply(file, values, signal) {
      if (values.digest !== undefined) mustBeFor(file, values.digest);
      const parts = (values.edits as readonly Values[]).map(({ old = "", text = "", times }) => ({
        ...{ op: "replace_text", old, new: text },
        ...(times === undefined ? {} : { times }),
      }));
      return edited(
        file,
        await code.propose(file.place.relative, file.sha256, parts, signal),
        false,
      );
    },
  };
}

function patch(code: Code): EditFormat {
  return {
    ...lineNumbers,
    name: "patch",
    how: "patch is a unified diff for this one file, with some unchanged lines around each change. Its lines have to stand in the file exactly. With the digest that read showed, a file that somebody changed meanwhile is refused.",
    properties: { digest: string, patch: string },
    required: ["patch"],
    async apply(file, values, signal) {
      if (values.digest !== undefined) mustBeFor(file, values.digest);
      const parts = [{ op: "patch", patch: values.patch ?? "" }];
      return edited(
        file,
        await code.propose(file.place.relative, file.sha256, parts, signal),
        false,
      );
    },
  };
}

/** The new text out of the piece that the program gave. It has to be exactly the version that the program means. */
function edited(file: TextFile, proposal: PatchProposal, hasAnchors: boolean): Edited {
  const { at, remove, insert_hex, after_sha256, near, remarks } = proposal;
  const old = bytesOf(file, file.text);
  const whole = Buffer.concat([
    old.subarray(0, at),
    Buffer.from(insert_hex, "hex"),
    old.subarray(at + remove),
  ]).toString("utf8");
  const text = file.hasMark ? whole.slice(1) : whole;
  if (sha256Of(bytesOf(file, text)) !== after_sha256) throw changed(file);
  return {
    text,
    near: near.map((line) => ({
      mark: hasAnchors ? line.anchor : String(line.line),
      text: line.text,
    })),
    remarks,
  };
}

const string = { type: "string" };
const listOf = (properties: { readonly [name: string]: object }, ...required: string[]) => ({
  type: "array",
  minItems: 1,
  maxItems: 200,
  items: { type: "object", properties, required, additionalProperties: false },
});

const isText = (value: Given): value is string => typeof value === "string";

const changed = (file: TextFile) =>
  new ToolError(
    "ERR_STALE_BASE",
    `${file.place.relative} was changed meanwhile. Nothing was written. Read it again.`,
    "none",
  );

/** The direct tools for files (plan §7.2, §7.5): `read`, `edit` and `write`. */
import type { EffectRef, TaskContract, Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import { type EditFormat, isDigestOf, type LineRange, shortDigest } from "../files/edit-format.ts";
import { judgedPlace, type Place, placeOf } from "../files/place.ts";
import { removeParts, replaceFile, stale } from "../files/replace.ts";
import {
  bytesOf,
  digestOf,
  linesOf,
  readTextFile,
  sha256Of,
  type TextFile,
  withEndsOf,
} from "../files/text-file.ts";
import { type KernelAccess, wholeBlob } from "../kernel/access.ts";
import { removedIn } from "../run/redact.ts";
import { firstBytes } from "../text.ts";
import type {
  Action,
  ActionRequest,
  CallContext,
  Outcome,
  Seen,
  Tool,
  ToolClass,
} from "../tool.ts";
import { CORE, EDIT, READ, WRITE } from "./names.ts";

/** The kind of the effect of a written file. Its digests say what was there and what should be there. */
export const FILE_WRITE = "file_write";
const HANDLE = /^evidence:\/\/([0-9a-f]{64})$/;
const MAX_EVIDENCE_BYTES = 8 << 20;
/** Room for the first line of an answer and for the note at its end. */
const FRAME_BYTES = 400;

const path = { type: "string", minLength: 1 };

/** `outputBytes`: what the model reads of one result. `read` ends its page at a whole line before that. */
export function readTool(kernel: KernelAccess, format: EditFormat, outputBytes: number): Tool {
  return {
    name: READ,
    source: CORE,
    toolClass: "read",
    changes: false,
    description:
      "Shows a text file with line numbers and its digest, or stored output behind an evidence:// handle. A long one comes in pages.",
    parameters: {
      type: "object",
      properties: {
        path,
        from: { type: "integer", minimum: 1 },
        lines: { type: "integer", minimum: 1 },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async asks(values, { contract }) {
      // Stored output belongs to the project, and the kernel gives only that of this project. So the question is the same.
      const given = String(values.path);
      const place = await placeOf(contract.project.root, HANDLE.test(given) ? "." : given);
      return [request("fs_read", "read", place)];
    },
    async prepare(values, context, asks) {
      const given = String(values.path);
      const digest = HANDLE.exec(given)?.[1];
      const run =
        digest === undefined
          ? async () => {
              const place = await judged(context.contract, asks);
              const file = await readTextFile(place);
              if (file === null) throw missing(place);
              return page(place.relative, file, values, context, format, outputBytes);
            }
          : async () => {
              const { bytes, total } = await wholeBlob(kernel, digest, MAX_EVIDENCE_BYTES);
              const text = firstBytes(bytes, MAX_EVIDENCE_BYTES);
              const name =
                total > bytes.length ? `${given} (its first ${bytes.length} bytes)` : given;
              return page(name, { text, sha256: digest }, values, context, plain, outputBytes);
            };
      return { summary: `read ${given}`, effects: [], run };
    },
  };
}

/** Stored output cannot be edited, so it has no digest to give back. */
const plain: Pick<EditFormat, "show"> = {
  show: (_file, lines, range) =>
    lines
      .slice(range.from - 1, range.to)
      .map((line, index) => `${range.from + index}|${line}`)
      .join("\n"),
};

function page(
  name: string,
  file: Pick<TextFile, "text" | "sha256">,
  values: Values,
  context: CallContext,
  format: Pick<EditFormat, "show">,
  outputBytes: number,
): Outcome {
  const lines = linesOf(file.text);
  const from = typeof values.from === "number" ? values.from : 1;
  const wanted = typeof values.lines === "number" ? values.lines : lines.length;
  const to = Math.min(lines.length, from + wanted - 1);
  if (from > Math.max(1, lines.length)) {
    const text = `there is no line ${from}. ${name} has ${lines.length}.`;
    throw new ToolError("ERR_LINE_MISSING", text, "none");
  }
  if (context.reader === "script") {
    // A script writes back what it got, so the end of the last line has to be there.
    const isEnded = to === lines.length && file.text.endsWith("\n");
    const text = lines.slice(from - 1, to).join("\n") + (isEnded ? "\n" : "");
    const digest = shortDigest(file.sha256);
    return { ok: true, text, value: { text, from, to, total: lines.length, digest } };
  }
  const room = outputBytes - FRAME_BYTES - Buffer.byteLength(name);
  const shown = fitting(lines, { from, to }, room);
  const cut = lines[from - 1];
  const isCut = shown.to === from && Buffer.byteLength(cut ?? "") > room;
  const part = isCut ? { ...shown, lines: withCut(lines, from, room) } : { ...shown, lines };
  const head = `${name}: lines ${from}-${shown.to} of ${lines.length}`;
  const notes = [
    ...(isCut ? [`[line ${from} has ${Buffer.byteLength(cut ?? "")} bytes and is cut]`] : []),
    ...(shown.to < to ? [`[more: read from ${shown.to + 1}]`] : []),
  ];
  const body =
    lines.length === 0
      ? format.show(file, [], { from: 1, to: 0 })
      : format.show(file, part.lines, shown);
  return {
    ok: true,
    text: [lines.length === 0 ? `${name}: empty` : head, body, ...notes].join("\n"),
  };
}

/** As many whole lines as fit, and at least one. */
function fitting(lines: readonly string[], range: LineRange, room: number): LineRange {
  let used = 0;
  let to = range.from - 1;
  while (to < range.to) {
    used += Buffer.byteLength(lines[to] ?? "") + String(to + 1).length + 2;
    if (used > room && to >= range.from) break;
    to += 1;
  }
  return { from: range.from, to };
}

function withCut(lines: readonly string[], at: number, room: number): string[] {
  const copy = [...lines];
  copy[at - 1] = firstBytes(Buffer.from(copy[at - 1] ?? "", "utf8"), room);
  return copy;
}

export function editTool(format: EditFormat): Tool {
  return {
    name: EDIT,
    source: CORE,
    toolClass: "edit",
    changes: true,
    description: `Changes lines of a file that you have read. ${format.how}`,
    parameters: {
      type: "object",
      properties: { path, ...format.properties },
      required: ["path", ...format.required],
      additionalProperties: false,
    },
    asks: (values, { contract }) => both("edit", contract, values),
    async prepare(values, { contract }, asks) {
      const place = await judged(contract, asks);
      const file = await readTextFile(place);
      if (file === null) throw missing(place);
      const { text, changed } = format.apply(file, values);
      keepsCredentials(file, text);
      const bytes = bytesOf(file, text);
      const after = sha256Of(bytes);
      if (after === file.sha256) {
        const same = `${place.relative} has this content already. Nothing was written.`;
        throw new ToolError("ERR_EDIT_NO_CHANGE", same, "none");
      }
      const lines = linesOf(text);
      const near = {
        from: Math.max(1, changed.from - 2),
        to: Math.min(lines.length, changed.to + 2),
      };
      const body = format.show({ sha256: after }, lines, near);
      return written(
        place,
        file.sha256,
        { bytes, after, mode: file.mode },
        `edit ${place.relative}`,
        {
          text: `${place.relative} is changed. Around the change it is now:\n${body}`,
          digest: shortDigest(after),
        },
      );
    },
    probe: look,
  };
}

export function writeTool(): Tool {
  return {
    name: WRITE,
    source: CORE,
    toolClass: "write",
    changes: true,
    description:
      "Makes a new text file with its folders. To replace a whole file that is there, give the digest that read showed.",
    parameters: {
      type: "object",
      properties: { path, text: { type: "string" }, digest: { type: "string" } },
      required: ["path", "text"],
      additionalProperties: false,
    },
    asks: (values, { contract }) => both("write", contract, values),
    async prepare(values, { contract }, asks) {
      const place = await judged(contract, asks);
      const file = await readTextFile(place);
      if (file === null && values.digest !== undefined) throw stale(place);
      if (file !== null && values.digest === undefined) {
        const text = `${place.relative} is there already. Nothing was written. Read it, then use edit, or write with its digest.`;
        throw new ToolError("ERR_FILE_EXISTS", text, "none");
      }
      if (file !== null && !isDigestOf(values.digest, file.sha256)) throw stale(place);
      const text = withEndsOf(file, String(values.text));
      if (file !== null) keepsCredentials(file, text);
      const bytes = bytesOf(file ?? { hasMark: false }, text);
      const after = sha256Of(bytes);
      const count = linesOf(text).length;
      return written(
        place,
        file?.sha256 ?? null,
        { bytes, after, mode: file?.mode ?? 0o644 },
        `write ${place.relative}`,
        {
          text: `${place.relative} is written: ${count} lines, digest ${shortDigest(after)}`,
          digest: shortDigest(after),
        },
      );
    },
    probe: look,
  };
}

function written(
  place: Place,
  before: string | null,
  next: { readonly bytes: Buffer; readonly after: string; readonly mode: number },
  summary: string,
  answer: { readonly text: string; readonly digest: string },
): Action {
  const { bytes, after, mode } = next;
  return {
    summary,
    effects: [
      {
        kind: FILE_WRITE,
        target: place.relative,
        ...(before === null ? {} : { before_sha256: before }),
        after_sha256: after,
      },
    ],
    async run({ signal }) {
      await replaceFile({ place, bytes, before, mode }, signal);
      return { ok: true, text: answer.text, effect: "done", value: { digest: answer.digest } };
    },
  };
}

/** What became of a write: the digests decide. A file that somebody else changed meanwhile says nothing. */
async function look(effect: EffectRef, contract: TaskContract): Promise<Seen> {
  if (effect.kind !== FILE_WRITE || effect.expected_after_sha256 === undefined) return "unknown";
  const place = await placeOf(contract.project.root, effect.target);
  const now = await digestOf(place);
  await removeParts(place, effect.expected_after_sha256);
  if (now === effect.expected_after_sha256) return "applied";
  return now === (effect.expected_before_sha256 ?? null) ? "not_applied" : "unknown";
}

/** Where the kernel was asked about, and nothing else: a link of the path may lead somewhere else by now. */
const judged = (contract: TaskContract, asks: readonly ActionRequest[]): Promise<Place> =>
  judgedPlace(contract.project.root, asks[0]?.paths?.[0]);

async function both(
  toolClass: ToolClass,
  contract: TaskContract,
  values: Values,
): Promise<ActionRequest[]> {
  const place = await placeOf(contract.project.root, String(values.path));
  return [request("fs_read", toolClass, place), request("fs_write", toolClass, place)];
}

function request(
  permission: "fs_read" | "fs_write",
  toolClass: ToolClass,
  place: Place,
): ActionRequest {
  return { permission, tool_class: toolClass, paths: [place.absolute] };
}

/** Whoever read the file got other words for a credential in it. Written back, they would take its place. */
function keepsCredentials(file: TextFile, text: string): void {
  if (removedIn(text) <= removedIn(file.text)) return;
  const why = `Nothing was written: ${file.place.relative} has a credential that you were not shown, and the text has "removed" in its place. Edit only the other lines.`;
  throw new ToolError("ERR_EDIT_INVALID", why, "none");
}

function missing(place: Place): ToolError {
  return new ToolError("ERR_FILE_MISSING", `there is no file ${place.relative}`, "none");
}

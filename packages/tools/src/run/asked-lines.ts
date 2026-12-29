/**
 * The files that a question of the kernel would change, with their lines (D240). Every surface reads them here, so all of them show the same. The
 * kernel made the lines and covered the stored secrets. What has the form of a key is taken out here, as from everything that this process reads.
 */
import {
  type ApprovalQuestion,
  type AskedFile,
  askedFiles,
  type ChangedLines,
  type KernelClient,
  KernelError,
} from "@harness/protocol";
import { withoutKeys } from "./private-key.ts";
import { byForm } from "./redact.ts";

export type AskedLine = ChangedLines["lines"][number];

export interface FileAsked extends AskedFile {
  readonly lines: readonly AskedLine[];
}

/** The kernel gives at most so much in one answer. */
const PIECE_BYTES = 1 << 20;

/** Null: the question is not about files that change. */
export async function filesAsked(
  kernel: Pick<KernelClient, "call">,
  approval: Pick<ApprovalQuestion["approval"], "project_id" | "scopes" | "payload">,
): Promise<readonly FileAsked[] | null> {
  const asked = askedFiles(approval);
  if (asked === null) return null;
  const pieces: Buffer[] = [];
  let isCovered = false;
  try {
    for (let offset = 0, total = 1; offset < total; ) {
      const range = { sha256: asked.lines, offset, length: PIECE_BYTES, redacted: true };
      const piece = await kernel.call("store.get_blob", {
        project_id: approval.project_id,
        ...range,
      });
      if (piece.length === 0) break;
      pieces.push(Buffer.from(piece.data_hex, "hex"));
      // A secret can have been stored after the question.
      isCovered ||= piece.redacted === true;
      offset += piece.length;
      total = piece.total;
    }
  } catch (error) {
    if (!(error instanceof KernelError) || error.outcome !== "answered") throw error;
    // Whoever cannot read the lines hears how many there are, and still can say no.
    return asked.files.map(({ missing, added, removed, ...file }) => {
      const all = (added ?? 0) + (removed ?? 0);
      return { ...file, added, removed, missing: Math.max(missing, all, 1), lines: [] };
    });
  }
  const shown = JSON.parse(Buffer.concat(pieces).toString("utf8")) as readonly ChangedLines[];
  return asked.files.map((file, at) => {
    const own = shown[at];
    // The digest in the question names these lines. Where a stored secret is covered, it is covered in the name of the file, too.
    if (own === undefined || (own.path !== file.path && !isCovered))
      throw new Error("the lines belong to another question");
    const lines = withoutKeysIn(own.lines);
    const hidden = lines.filter(({ text }, line) => text !== own.lines[line]?.text).length;
    return { ...file, path: own.path, lines, partial: file.partial + hidden + (isCovered ? 1 : 0) };
  });
}

/** Whether somebody who has read these files has read all of the change. */
export const isWhole = (files: readonly AskedFile[]): boolean =>
  files.every(({ missing, partial, why }) => missing === 0 && partial === 0 && why === null);

/** A private key goes over many lines, so all of them are looked at as one text first. Every line keeps its place. */
export function withoutKeysIn(lines: readonly AskedLine[]): readonly AskedLine[] {
  const clean = withoutKeys(lines.map(({ text }) => text).join("\n")).split("\n");
  return lines.map((line, at) => ({ ...line, text: byForm(clean[at] ?? "") }));
}

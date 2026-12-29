/**
 * What the kernel hears of a change of files that a person has to allow (D240): both digests of each file, and between them the bytes that go and
 * the text that comes. The kernel reads the file itself, makes the lines that the person sees out of this, and binds the digests.
 */
import type { FileEdit, FileToChange } from "@harness/protocol";

/** What one file becomes. */
export interface FileVersions {
  /** Where the kernel judged it. */
  readonly path: string;
  /** Null for a new file. */
  readonly before: { readonly bytes: Buffer; readonly sha256: string } | null;
  readonly after: { readonly bytes: Buffer; readonly sha256: string };
}

/** Of all texts of one question, as they stand in the message. One message to the kernel has 4 MiB. */
const MOST_TOLD = 3 << 20;

/** The change by the path of each file. A text that is too large stays away, and the question says so. */
export function toldOf(
  versions: readonly FileVersions[],
  most = MOST_TOLD,
): ReadonlyMap<string, FileToChange> {
  let room = most;
  const told = new Map<string, FileToChange>();
  for (const { path, before, after } of versions) {
    const digests = { before_sha256: before?.sha256 ?? null, after_sha256: after.sha256 };
    const edit = editBetween(before?.bytes ?? Buffer.alloc(0), after.bytes);
    const size = Buffer.byteLength(JSON.stringify(edit.text));
    if (size > room) {
      told.set(path, { ...digests, why: "too_large" });
      continue;
    }
    room -= size;
    told.set(path, { ...digests, edit });
  }
  return told;
}

/** In the middle of a sign of UTF-8. */
const isInside = (bytes: Buffer, at: number): boolean => ((bytes[at] ?? 0) & 0xc0) === 0x80;

/** From the first byte that is another one to the last one, in whole signs. */
export function editBetween(before: Buffer, after: Buffer): FileEdit {
  const least = Math.min(before.length, after.length);
  let at = 0;
  while (at < least && before[at] === after[at]) at += 1;
  while (at > 0 && (isInside(before, at) || isInside(after, at))) at -= 1;
  let same = 0;
  while (same < least - at && before[before.length - 1 - same] === after[after.length - 1 - same])
    same += 1;
  while (same > 0 && isInside(before, before.length - same)) same -= 1;
  return {
    at,
    gone: before.length - same - at,
    text: after.subarray(at, after.length - same).toString("utf8"),
  };
}

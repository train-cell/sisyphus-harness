/** Text of tools and servers on its way to the model. */

const HEAD_SHARE = 0.4;

/** Up to so many bytes, without half a letter. */
export function firstBytes(bytes: Buffer, limit: number): string {
  let end = Math.min(limit, bytes.length);
  while (end > 0 && end < bytes.length && isInside(bytes[end])) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

/** From the end, up to so many bytes, without half a letter. */
export function lastBytes(bytes: Buffer, limit: number): string {
  let start = Math.max(0, bytes.length - limit);
  while (start < bytes.length && isInside(bytes[start])) start += 1;
  return bytes.subarray(start).toString("utf8");
}

/** A byte that continues a letter of UTF-8. */
const isInside = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** Beginning and end of a long text. The end says how something went, so it gets more. `where` says where the rest is. */
export function shortened(text: string, limit: number, where: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return text;
  const head = firstBytes(bytes, Math.floor(limit * HEAD_SHARE));
  const tail = lastBytes(bytes, limit - Math.floor(limit * HEAD_SHARE));
  const left = bytes.length - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${head}\n[${left} of ${bytes.length} bytes are left out here. ${where}]\n${tail}`;
}

/** One short line without signs that a terminal obeys or that change the direction of a text. */
export function oneLine(text: string, maxLetters: number): string {
  const line = visible(text).replace(/\s+/g, " ").trim();
  const letters = [...line];
  return letters.length <= maxLetters ? line : `${letters.slice(0, maxLetters - 1).join("")}…`;
}

/** The first sentence of a description. */
export function firstSentence(text: string, maxLetters: number): string {
  const line = oneLine(text, 1_000);
  const end = /[.!?;](\s|$)/.exec(line);
  return oneLine(end === null ? line : line.slice(0, end.index), maxLetters);
}

/** Text without control signs (but for the end of a line and the tabulator) and without hidden signs. */
export function visible(text: string): string {
  return text.toWellFormed().replace(HIDDEN, "");
}

// Direction marks, joiners without a width and the letters of the tag block: a person would not see them.
const HIDDEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these signs are what is taken out
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/** Greek and Latin letters without accents, in small letters and with one form of the last sigma, for a search. */
export function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ς", "σ");
}

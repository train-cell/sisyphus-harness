/** Text of tools and servers on its way to the model. */

/** What stands where the kernel has hidden a key that it keeps (`trust.redact_many`). */
export const STARS = "***";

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

/**
 * A part of the bytes that a read gave, from `limit` bytes: from the first whole letter, and without a letter that the read cut at its
 * end. `from` and `to` are where the part is in the bytes, so that the next read begins at `to`. A read that gave fewer bytes than
 * `limit` is the end of the output of a job that has ended, so a letter at its end is kept as it is. A job that runs may still write
 * the rest of that letter: then the letter at the end is left for the next read. A letter has at most four bytes.
 */
export function wholePiece(
  bytes: Buffer,
  limit: number,
  running: boolean,
): { from: number; to: number; text: string } {
  let from = 0;
  while (from < bytes.length && isInside(bytes[from])) from += 1;
  let to = bytes.length;
  // A job that runs may still write the rest of a letter, so its last letter is always left for the next read. A job that has
  // ended has no more bytes to come: only a cut at the limit leaves a letter for the next read, and the last letter may be broken.
  if (running || bytes.length >= limit) {
    let start = to - 1;
    while (start >= from && isInside(bytes[start])) start -= 1;
    if (start >= from && start + sizeOfLetter(bytes[start] ?? 0) > to) to = start;
  }
  return { from, to, text: bytes.subarray(from, to).toString("utf8") };
}

/** How many bytes the letter that begins with this byte has. */
const sizeOfLetter = (lead: number): number =>
  lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;

/** A byte that continues a letter of UTF-8. */
const isInside = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** With one of these a text in UTF-16 begins. */
export const hasWideMark = (bytes: Buffer): boolean =>
  /^(?:fffe|feff)$/.test(bytes.toString("hex", 0, 2));

/** What stands for a letter that cannot be read. A text can have this sign itself, and then these are its bytes, seen as Latin ones. */
const BROKEN = "\ufffd";
const WRITTEN = "\xef\xbf\xbd";
/** Ά in the Greek table of Windows and in the one of ISO. Their other small letters stand in the same places. */
const [ALPHA_OF_WINDOWS, ALPHA_OF_ISO] = [0xa2, 0xb6];

/**
 * How a text that is no UTF-8 can be made readable. A command that takes it for something else would pass and give other words: a log that was cut
 * inside a letter is UTF-8 with one broken place, and the two Greek tables have Ά in two places.
 */
export function wayToRead(bytes: Buffer): string {
  const older = (table: string) =>
    `When it is an older text, make a copy that can be read, for a Greek one: iconv -f ${table} -t UTF-8 OLD > NEW`;
  if (hasWideMark(bytes)) return older("UTF-16");
  const text = bytes.toString("utf8");
  const pieces = text.split(BROKEN);
  const broken = pieces.length - bytes.toString("latin1").split(WRITTEN).length;
  const whole = text.match(/[^\p{ASCII}\ufffd]/gu)?.length ?? 0;
  if (whole > broken) {
    let at = 0;
    for (const piece of pieces) {
      at += Buffer.byteLength(piece);
      if (bytes.toString("latin1", at, at + 3) !== WRITTEN) break;
      at += 3;
    }
    return `Its other letters are UTF-8, and the first broken one is at byte ${at + 1}, as in a text that was cut. A copy without what is broken: iconv -c -f UTF-8 -t UTF-8 OLD > NEW`;
  }
  const isOfIso =
    bytes.includes(ALPHA_OF_ISO) &&
    !bytes.includes(ALPHA_OF_WINDOWS) &&
    // ISO has no letters there.
    !bytes.some((byte) => byte >= 0x80 && byte < 0xa0);
  return older(isOfIso ? "ISO-8859-7" : "WINDOWS-1253");
}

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

/**
 * Every sign that nobody sees, that looks like a space and is none, or that means nothing: controls, direction marks, joiners, letters
 * without a shape, variants. The end of a line and the tabulator are among them, so whoever writes them out decides about those. This is the
 * whole list. The one above has only what never belongs to a text, and is taken out of it without a word.
 */
const UNSEEN = /(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{16fe4}\u{1d159}]/gu;
/** More accents on one letter than any language writes. They are drawn over the lines around it. */
const PILED = /(\p{M}{6})(\p{M}+)/gu;

type Name = (sign: string) => string;

/**
 * For a text that somebody says yes to: every such sign as `name` writes it. Pictures of several signs come apart too, because a command
 * runs with all of them.
 */
export function written(text: string, name: Name): string {
  return apart(
    text.toWellFormed().replace(UNSEEN, (sign) => name(sign)),
    name,
  );
}

/** Scripts in which joiners, and variants of Mongolian, belong between the letters. */
const JOINING =
  "Arabic Syriac Nko Mongolian Devanagari Bengali Gurmukhi Gujarati Oriya Tamil Telugu Kannada Malayalam Sinhala Khmer Myanmar";
const LETTER = `[${JOINING.replace(/\w+ ?/g, (name) => `\\p{Script=${name.trim()}}`)}]`;
/** What stands in a text with good reason: pictures of several signs, spaces of other languages, signs of a font, and those joiners. */
const USUAL = [
  String.raw`\p{RGI_Emoji}|\p{Extended_Pictographic}[\ufe0e\ufe0f]|[\p{Co}\p{Cn}\p{Zs}]`,
  String.raw`(?<=${LETTER})[\u200c\u200d\u180b-\u180d\u180f](?=${LETTER})`,
].join("|");
const USUAL_OR_UNSEEN = new RegExp(`(?<usual>${USUAL})|${UNSEEN.source}`, "gv");

/** For a text that somebody reads, for example a changed file: only the signs that have no business there. */
export function writtenInText(text: string, name: Name): string {
  const found = text
    .toWellFormed()
    .replace(USUAL_OR_UNSEEN, (sign: string, usual: string | undefined) =>
      usual === undefined ? name(sign) : sign,
    );
  return apart(found, name);
}

const apart = (text: string, name: Name): string =>
  text.replace(PILED, (_all, few: string, more: string) => few + [...more].map(name).join(""));

/** Greek and Latin letters without accents, in small letters and with one form of the last sigma, for a search. */
export function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ς", "σ");
}

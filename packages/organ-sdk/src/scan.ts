/**
 * Finds what must not ship in a plugin's text: secrets, hidden characters and personal data. A finding names the file and the line
 * only. It never repeats the text it found, so a report cannot leak the value that it refused.
 */

import { OrganError, type OrganErrorCode } from "./errors.ts";

export interface Finding {
  readonly code: Extract<
    OrganErrorCode,
    "ERR_SECRET" | "ERR_HIDDEN_CHARACTER" | "ERR_PERSONAL_DATA"
  >;
  readonly path: string;
  readonly line: number;
}

/**
 * Shapes of keys and tokens that are real credentials. Each pattern needs the whole shape, so ordinary words do not match. Every part has a
 * greatest length: a line of millions of letters that a stranger has written must not hold up the scan.
 */
const SECRETS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[opusr]_[A-Za-z0-9]{30}/,
  /\bgithub_pat_[A-Za-z0-9_]{40}/,
  /\bglpat-[A-Za-z0-9_-]{20}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\b(?:hf|npm)_[A-Za-z0-9]{30}/,
  /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{16}/,
  /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY-----/,
  /\b(?:Bearer|Basic)\s{1,4}(?=[A-Za-z+/_.~=-]{0,60}\d)[A-Za-z0-9+/_.~=-]{16}/,
];
/** A named secret with a long value: `api_key = "…"`, `"password": "…"`, `SERVICE_TOKEN=…`. */
const NAMED =
  /(?:api[_-]?key|secret|token|passw(?:or)?d|passphrase|κωδικ[όο]ς|συνθηματικ[όο])["']?\s{0,4}[:=]\s{0,4}["']?([A-Za-z0-9_+/=-]{16,200})(.?)/giu;

/** True when a line holds a credential. A call or a member of a program after the sign is no value: `token = tokenOfTheSession()`. */
function holdsSecret(line: string): boolean {
  if (SECRETS.some((pattern) => pattern.test(line))) return true;
  return [...line.matchAll(NAMED)].some(([, , after]) => after !== "(" && after !== ".");
}

/** From and to, both included. The kernel refuses the same signs in a name (`names.rs`). */
const UNSEEN: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

/** The sign that joins several emoji into one. There a reader sees what it does, so it is not looked for in the lines of a text. */
const JOINER =
  /(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)\u200d(?=\p{Extended_Pictographic})/gu;

/**
 * True when the text has a sign that a reader does not see and a program does: a control character other than tab, line feed and carriage
 * return, a mark without a width, one that turns the direction of the text, or a tag. The numbers are compared one by one, so this file has
 * no such sign in it.
 */
export function hiddenIn(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (UNSEEN.some(([from, to]) => code >= from && code <= to)) return true;
  }
  return false;
}

/** Home folders of people, which are written as `/Users/<name>` or `/home/<name>`. The name `example` is the placeholder. */
const HOME_PATH = /\/(?:Users|home)\/([^/\s"'`]{1,64})/g;
/** Mail addresses. Only the example domains are placeholders. */
const MAIL = /[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63})/g;
const EXAMPLE_DOMAIN = /^example\.(com|org|net)$/;
/** Telephone numbers in international form. The only placeholder is +1 555 555 0100. */
const PHONE = /(?<![\w+])\+\d[\d ()-]{6,30}\d/g;
const PHONE_PLACEHOLDER = "15555550100";

/** Every finding in the text of the files, in file and line order. A file that is no text is refused, so none is passed over. */
export function findingsOf(
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): Finding[] {
  return files.flatMap((file) => scanBytes(file.path, file.bytes));
}

/** Refuses with the first finding, if there is one. The message names the file and line, never the text. */
export function refuseFindings(findings: readonly Finding[]): void {
  const [first] = findings;
  if (first !== undefined) throw new OrganError(first.code, `${first.path} line ${first.line}`);
}

export function scanBytes(path: string, bytes: Uint8Array): Finding[] {
  const found: Finding[] = [];
  const lines = decodeText(path, bytes).split("\n");
  lines.forEach((line, index) => {
    const at = index + 1;
    if (holdsSecret(line)) found.push({ code: "ERR_SECRET", path, line: at });
    if (hiddenIn(line.replaceAll(JOINER, "")))
      found.push({ code: "ERR_HIDDEN_CHARACTER", path, line: at });
    for (const match of line.matchAll(HOME_PATH))
      if (match[1] !== "example") found.push({ code: "ERR_PERSONAL_DATA", path, line: at });
    for (const match of line.matchAll(MAIL))
      if (!EXAMPLE_DOMAIN.test(match[1] ?? ""))
        found.push({ code: "ERR_PERSONAL_DATA", path, line: at });
    for (const match of line.matchAll(PHONE))
      if (match[0].replace(/\D/g, "") !== PHONE_PLACEHOLDER)
        found.push({ code: "ERR_PERSONAL_DATA", path, line: at });
  });
  return found;
}

/**
 * The same for every text in a value of JSON, as the store would hold it, and for the names of its members: a model reads the name of an argument
 * as it reads what stands beside it. In the letters of the file a hidden sign can stand as a number, and a key behind an escaped quote, and the
 * scan of the file sees neither.
 */
export function scanValue(path: string, value: unknown): Finding[] {
  const found: Finding[] = [];
  /** Says whether the text is clean. The findings go in one by one, because a text can have more of them than a call can take. */
  const isClean = (text: string): boolean => {
    const inText = scanBytes(path, new TextEncoder().encode(text));
    for (const one of inText) found.push(one);
    return inText.length === 0;
  };
  // One after the other and without a call inside of a call: a few bytes of a stranger make a value deeper than those can go.
  const rest: unknown[] = [value];
  while (rest.length > 0) {
    const one = rest.pop();
    if (typeof one === "string") isClean(one);
    if (typeof one !== "object" || one === null) continue;
    if (Array.isArray(one)) {
      for (const inside of one) rest.push(inside);
      continue;
    }
    for (const [name, inside] of Object.entries(one)) {
      const isNameClean = isClean(name);
      if (typeof inside !== "string") {
        rest.push(inside);
        continue;
      }
      // `api_key` says of the text beside it that it is one.
      if (isClean(inside) && isNameClean) isClean(`${name}: ${inside}`);
    }
  }
  return found;
}

/**
 * The text of a file. A file that has a NUL byte or is not UTF-8 is refused with ERR_ENCODING: it cannot be read as text, so it cannot
 * be scanned, and nothing is skipped in silence.
 */
export function decodeText(path: string, bytes: Uint8Array): string {
  if (bytes.includes(0))
    throw new OrganError("ERR_ENCODING", `${path} has a NUL byte, so it is not text`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // intentionally ignored: the error is replaced by the refusal below, which names the file
    throw new OrganError("ERR_ENCODING", `${path} is not UTF-8 text`);
  }
}

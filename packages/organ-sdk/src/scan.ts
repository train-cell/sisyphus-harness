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

/** Shapes of keys and tokens that are real credentials. Each pattern needs the whole shape, so ordinary words do not match. */
const SECRETS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A named secret with a long value: `api_key = "..."`, `password: ...`.
  /\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{16,}/i,
];

/**
 * True when the text has a character that a reader does not see but a program does: a control character other than tab, line
 * feed and carriage return, a zero-width mark, a bidirectional control, the byte-order mark or a tag character. The code points are
 * checked one by one, so no pattern of this file has a control character in it.
 */
export function hiddenIn(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    if (code === 0x7f || code === 0xfeff) return true;
    if (code >= 0x200b && code <= 0x200f) return true;
    if (code >= 0x202a && code <= 0x202e) return true;
    if (code >= 0x2060 && code <= 0x2069) return true;
    if (code >= 0xe0000 && code <= 0xe007f) return true;
  }
  return false;
}

/** Home folders of people, which are written as `/Users/<name>` or `/home/<name>`. The name `example` is the placeholder. */
const HOME_PATH = /\/(?:Users|home)\/([^/\s"'`]+)/g;
/** Mail addresses. Only the example domains are placeholders. */
const MAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const EXAMPLE_DOMAIN = /^example\.(com|org|net)$/;
/** Telephone numbers in international form. The only placeholder is +1 555 555 0100. */
const PHONE = /(?<![\w+])\+\d[\d ()-]{6,}\d/g;
const PHONE_PLACEHOLDER = "15555550100";

/** Every finding in the text of the files, in file and line order. Files that are not text are not read. */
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
    for (const pattern of SECRETS)
      if (pattern.test(line)) found.push({ code: "ERR_SECRET", path, line: at });
    if (hiddenIn(line)) found.push({ code: "ERR_HIDDEN_CHARACTER", path, line: at });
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

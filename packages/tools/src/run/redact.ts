/**
 * Takes credentials out of the results that this process reads itself: files, servers, stored content (Appendix B,
 * "Redaction"). The kernel does it for commands, with the stored secrets, whose values nobody here knows. So here a
 * credential is found by its form.
 */
import type { JsonValue } from "@harness/protocol";
import { STARS } from "../text.ts";
import { withoutKeys } from "./private-key.ts";

export type Redact = (text: string) => string;

const FORMS: readonly [string, RegExp][] = [
  [
    "private key",
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  ],
  ["key", /\bsk-(?:ant-|proj-|or-|svcacct-)?[A-Za-z0-9_-]{20,}/g],
  ["key", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g],
  ["key", /\bgithub_pat_[A-Za-z0-9_]{40,}/g],
  ["key", /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ["key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["key", /\bAIza[A-Za-z0-9_-]{35}/g],
  ["key", /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g],
  ["key", /\bhf_[A-Za-z0-9]{30,}\b/g],
  ["key", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["token", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/g],
];
/** The word before a value says that the value is a secret. The word stays, so that the text still makes sense. */
const BEARER = /\b(Bearer|Basic)(\s+)[A-Za-z0-9+/_.~=-]{16,}/g;

export const byForm: Redact = (text) => {
  let clean = text;
  for (const [what, form] of FORMS) clean = clean.replace(form, `[${what} removed]`);
  // A command can show the end of a key alone, and so can a list of changes.
  return withoutKeys(clean).replace(BEARER, "$1$2[token removed]");
};

const REMOVED = /\[(?:private key|key|token) removed\]/g;
/** How often a text has the words that stand for a credential that its reader was not shown. */
export const removedIn = (text: string): number => text.match(REMOVED)?.length ?? 0;

/** A text as its reader is shown it: with stars for each key that the kernel keeps. Nobody else knows these keys. */
export type AsShown = (text: string) => Promise<string>;

const starsIn = (text: string): number => text.split(STARS).length - 1;

/** The lines with stars that `next` has more often than `now`. */
function newStars(now: string, next: string): readonly string[] {
  const known = new Map<string, number>();
  for (const line of now.split("\n"))
    if (line.includes(STARS)) known.set(line, (known.get(line) ?? 0) + 1);
  const isNew = (line: string) => {
    const left = (known.get(line) ?? 0) - 1;
    known.set(line, left);
    return left < 0;
  };
  return next.split("\n").filter((line) => line.includes(STARS) && isNew(line));
}

/** Three stars where a value stands: no comment, no line of Markdown and no word in bold letters. */
const AS_VALUE = /(?<=[\s=:"'`>])\*{3}(?![\p{L}\p{N}*/])/u;
/** Whether new stars can be all that their writer was shown of a key. Nobody can say it for certain without the text from which they came. */
export const mayStandForKey = (now: string, next: string): boolean =>
  newStars(now, next).some((line) => line.trim() !== STARS && AS_VALUE.test(line));

/**
 * Whether `next`, in the place of `now`, would lose a key whose place its writer has seen as stars: a line with stars is new, and fewer keys
 * are there than before. So a line that was taken out is no loss, and neither are stars that a person has in the file.
 */
export async function losesKeys(now: string, next: string, asShown: AsShown): Promise<boolean> {
  if (newStars(now, next).length === 0) return false;
  const keysIn = async (text: string) => starsIn(await asShown(text)) - starsIn(text);
  const before = await keysIn(now);
  return before > 0 && (await keysIn(next)) < before;
}

/** Every text and every name in a value. */
export function redactValue(value: JsonValue, redact: Redact): JsonValue {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, redact));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [redact(name), redactValue(item, redact)]),
  );
}

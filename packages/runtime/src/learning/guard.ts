/**
 * Keeps out of a proposal what holds for one time only, what is about a person, what is secret and what is private. It is
 * strict: a lesson that is lost can be taught again, and a name that got into a rule goes into every prompt.
 *
 * It knows forms, not meanings. A name of a person that stands in English text without a word such as "send to" or "my
 * name is" looks like any other name. The person sees every proposal before it counts, and that is the last look.
 */
import type { Lesson } from "./lesson.ts";
import type { Finding } from "./recognize.ts";
import { plain } from "./words.ts";

export type Refusal = "one_time" | "personal" | "secret" | "private" | "too_vague";
/** Takes secrets out of a text. The redaction of the tools fits here. */
export type Redact = (text: string) => string;

export interface Wanted {
  readonly lesson: Lesson;
  /** The message, for what it says about its names. */
  readonly said: string;
  readonly span: Finding["span"];
  /** The request, when the rule would name it. */
  readonly request: string | null;
}

const MAX_REQUEST = 160;
const MAX_EXAMPLE = 2_000;

export function refusalOf(wanted: Wanted, redact: Redact): Refusal | null {
  const { lesson, said, span, request } = wanted;
  if (isPrivate(said)) return "private";
  const names = lesson.expects.flatMap((item) => {
    if (item.kind === "uses" || item.kind === "avoids") return [item.term];
    return item.kind === "leaves" || item.kind === "changes_only" ? [item.path] : [];
  });
  const texts = [...names, ...(lesson.when === null ? [] : [lesson.when])];
  if (request !== null) texts.push(request);
  for (const text of texts) {
    if (hasSecret(text, redact)) return "secret";
    if (isPrivate(text)) return "private";
    if (isPersonal(text)) return "personal";
  }
  if (names.some((name) => namesPerson(name, said))) return "personal";
  if (span === "once" || names.some(isOneTime)) return "one_time";
  if (request !== null && request.length > MAX_REQUEST) return "one_time";
  return names.some(isVague) ? "too_vague" : null;
}

/**
 * The request as the example of a test: neutral words for an address, a number and a home. Null when it is not clean then,
 * or too long to be an example.
 */
export function neutral(request: string, redact: Redact): string | null {
  const text = request
    .normalize("NFC")
    .trim()
    .replace(MAIL, "someone@example.com")
    .replace(HOME, (_whole, folder: string) => `${folder}example`)
    .replace(PHONE, (found) => (digitsIn(found) >= MIN_PHONE ? "+1 555 555 0100" : found));
  if (text === "" || text.length > MAX_EXAMPLE) return null;
  const rest = text
    .replaceAll("someone@example.com", "")
    .replaceAll("+1 555 555 0100", "")
    .replaceAll(/(?:\/Users|\/home|\\Users)[/\\]example/g, "");
  const isClean = !hasSecret(text, redact) && !isPrivate(text) && !isPersonal(rest);
  return isClean ? text : null;
}

const MAIL = /[\p{L}\d._%+-]{1,64}@[\p{L}\d-]{1,64}(?:\.[\p{L}\d-]{1,64})+/gu;
const HOME = /(\/Users\/|\/home\/|\\Users\\)[^/\\\s]+/g;
const PHONE = /(?<![\p{L}\d./-])\+?\d[\d ().-]{6,20}\d(?![\p{L}\d])/gu;
const MIN_PHONE = 8;
const ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[a-z][a-z+.-]{1,20}:\/\//iu;
/** The form of a bank account and of a card. */
const ACCOUNT = /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]){11,30}\b|\b(?:\d{4}[ -]?){3}\d{4}\b/u;
const PRIVATE = /(?:^|[\s/\\])private[/\\]|#noai\b|\bai\s*:\s*false\b/iu;
const SECRET =
  /(?:password|passwd|passphrase|secret|token|api[ _-]?key|κωδικ\p{L}*|συνθηματικ\p{L}*)["']?\s*(?:=|:|is\b|ειναι)\s*\S/u;

const digitsIn = (text: string): number => text.replace(/\D/g, "").length;
const isPrivate = (text: string): boolean => PRIVATE.test(text);
const hasSecret = (text: string, redact: Redact): boolean =>
  redact(text) !== text || SECRET.test(plain(text));

function isPersonal(text: string): boolean {
  // The patterns are used for replacing too, so each search begins at the start.
  if (text.search(MAIL) >= 0 || text.search(HOME) >= 0) return true;
  if (ADDRESS.test(text) || ACCOUNT.test(text)) return true;
  const numbers = text.match(PHONE) ?? [];
  if (numbers.some((found) => digitsIn(found) >= MIN_PHONE && !DATE.test(found))) return true;
  return GREEK_NAME.test(text) || INTRODUCES.test(plain(text));
}

const DATE = /^\d{4}-\d\d-\d\d$/u;
/** In a Greek sentence only names have a capital letter after a small one. */
const GREEK_NAME = /(?<=[\p{Ll},] )[Α-ΩΆΈΉΊΌΎΏ][α-ωάέήίόύώϊϋΐΰς]+/u;
const INTRODUCES = /\bmy name\b|\bi am called\b|(?:^|\s)(?:με λενε|λεγομαι|ονομαζομαι)(?:\s|$)/u;
/** Words before which a name is the name of somebody. */
const TO_SOMEBODY =
  /\b(?:send|mail|email|ask|tell|call|invite|ping|message|write to|cc)\b|(?:^|\s)(?:στειλ\p{L}*|ρωτ\p{L}*|πεσ|καλεσε|ειδοποιησε|γραψε στ\p{L}+)(?=[\s'])/u;

function namesPerson(name: string, said: string): boolean {
  const first = name.charAt(0);
  if (!/^\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?$/u.test(name) || first === "") return false;
  // `όχι Μαρία`: a Greek name with a capital letter is no command and no package.
  return (
    /\p{Script=Greek}/u.test(name) || TO_SOMEBODY.test(plain(said)) || INTRODUCES.test(plain(said))
  );
}

/** A date, a bare number, a digest, or a place that is gone tomorrow. */
function isOneTime(name: string): boolean {
  if (/^[\d\s:/-]+$/u.test(name)) return true;
  if (/^(?=.*\d)[0-9a-f]{7,}$/iu.test(name) || /^[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(name))
    return true;
  return /^(?:\/private)?\/(?:tmp|var\/folders)\//u.test(name);
}

const isVague = (name: string): boolean => name.trim().length < 2 || /[`\n]/u.test(name);

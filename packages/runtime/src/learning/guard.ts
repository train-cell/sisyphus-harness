/**
 * Keeps out of a proposal what holds for one time only, what is about a person, what is secret and what is private. It is
 * strict: a lesson that is lost can be taught again, and a name that got into a rule goes into every prompt.
 *
 * It knows forms, not meanings (person.ts says which names it cannot see). The person sees every proposal before it counts,
 * and that is the last look.
 */
import type { Lesson } from "./lesson.ts";
import { isPersonIn, mayNamePerson } from "./person.ts";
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
  if (request !== null && request.length <= MAX_REQUEST) texts.push(request);
  for (const text of texts) {
    if (hasSecret(text, redact)) return "secret";
    if (isPrivate(text)) return "private";
    if (isPersonal(text)) return "personal";
  }
  if (names.some((name) => isPersonIn(name, said))) return "personal";
  if (span === "once" || names.some(isOneTime)) return "one_time";
  // A rule is one line. A request of several lines often has a text in it that is not of the person.
  if (request !== null && (request.length > MAX_REQUEST || /[\r\n]/u.test(request)))
    return "one_time";
  return names.some(isVague) ? "too_vague" : null;
}

/**
 * The request as the example of a test: neutral words for an address, a number and a place outside the project. Null when it
 * is not clean then, or too long to be an example.
 */
export function neutral(request: string, redact: Redact): string | null {
  const text = request
    .normalize("NFC")
    .trim()
    .replace(MAIL, NEUTRAL_MAIL)
    .replace(
      OUTSIDE,
      (path) => `/Users/example/file${/\.[a-z\d]{1,5}(?=\.?$)/iu.exec(path)?.[0] ?? ""}`,
    )
    .replace(NUMBER, (found) => (isPhone(found) ? NEUTRAL_PHONE : found));
  if (text === "" || text.length > MAX_EXAMPLE) return null;
  const rest = text
    .replaceAll(NEUTRAL_MAIL, "")
    .replaceAll(NEUTRAL_PHONE, "")
    .replaceAll("/Users/example/file", "");
  const isClean = !hasSecret(text, redact) && !isPrivate(text) && !isPersonal(rest);
  return isClean ? text : null;
}

const NEUTRAL_MAIL = "someone@example.com";
const NEUTRAL_PHONE = "+1 555 555 0100";
const MAIL = /[\p{L}\d._%+-]{1,64}@[\p{L}\d-]{1,64}(?:\.[\p{L}\d-]{1,64})+/gu;
/** A home, or a place outside of every project: its folders say what somebody works on, and a replay has no such place. */
const OUTSIDE =
  /(?:(?<![\p{L}\d_./-])(?:~|\/(?:Volumes|mnt|media)(?=\/))|\/Users(?=\/)|\/home(?=\/)|\b[A-Za-z]:(?=\\)|\\Users(?=\\))[/\\][^\s"'`<>|,;:)]+/gu;
const MONTH = "(?:0?[1-9]|1[0-2])";
const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const YEAR = "(?:19|20)\\d\\d";
/** `2026-12-27`, `27.12.2026` and `2019-2026`: as many digits as a telephone number has, and no person behind them. */
const DATE = `(?:${YEAR}([-.])${MONTH}\\1${DAY}|${DAY}([-.])${MONTH}\\2${YEAR}|${YEAR} ?- ?${YEAR})(?![-.]?\\d)`;
const IS_DATE = new RegExp(`^${DATE}$`, "u");
/** A date, or what may be a telephone number. A date is tried first, so that a number beside it stands alone. */
const NUMBER = new RegExp(
  `(?<![\\p{L}\\d./-])(?:${DATE}|\\+?\\d[\\d ().-]{6,20}\\d(?![\\p{L}\\d]))`,
  "gu",
);
const MIN_PHONE = 8;
const ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[a-z][a-z+.-]{1,20}:\/\//iu;
/** The form of a bank account, of a card and of an identity card. */
const ACCOUNT =
  /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]){11,30}\b|\b(?:\d{4}[ -]?){3}\d{4}\b|(?<![\p{L}\d])\p{Lu}{2}[ -]?\d{6}(?!\d)/u;
const PRIVATE = /(?:^|[\s/\\])private[/\\]|#noai\b|\bai\s*:\s*false\b/iu;
const SECRET_NAME =
  "(?:password|passwd|passphrase|secret|token|api[ _-]?key|κωδικ\\p{L}*|συνθηματικ\\p{L}*)[\"']?";
const SECRET = new RegExp(`${SECRET_NAME}\\s*(?:=|:|is\\b|ειναι)\\s*\\S`, "u");
/** `My password hunter2`: a value with a digit in it stands right after its name. */
const SECRET_NEXT = new RegExp(
  `${SECRET_NAME}(?: \\p{L}{1,4}){0,2} (?=\\S*\\d)(?=\\S*\\p{L})[^\\s/]{6,}`,
  "u",
);
/** A long word with small letters, capital letters and digits is a key, whoever has made it. */
const KEY =
  /(?<![\p{L}\d_-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d[\w-]*\d)[\w-]{20,}(?![\p{L}\d_-])/u;

const isPhone = (found: string): boolean =>
  !isDate(found) && found.replace(/\D/g, "").length >= MIN_PHONE;
/** `2019-2026`: the years of a span go forward, and `2012-1999` is a whole number to call in some countries. */
function isDate(found: string): boolean {
  const [from, to] = /^(\d{4}) ?- ?(\d{4})$/u.exec(found)?.slice(1).map(Number) ?? [];
  return IS_DATE.test(found) && (from === undefined || to === undefined || from <= to);
}
const isPrivate = (text: string): boolean => PRIVATE.test(text);
const hasSecret = (text: string, redact: Redact): boolean =>
  redact(text) !== text ||
  SECRET.test(plain(text)) ||
  SECRET_NEXT.test(plain(text)) ||
  KEY.test(text);

function isPersonal(text: string): boolean {
  // The patterns are used for replacing too, so each search begins at the start.
  if (text.search(MAIL) >= 0 || text.search(OUTSIDE) >= 0) return true;
  if (ADDRESS.test(text) || ACCOUNT.test(text)) return true;
  if ((text.match(NUMBER) ?? []).some(isPhone)) return true;
  return mayNamePerson(text);
}

/** A date, a bare number, a digest, or a place that is gone tomorrow. */
function isOneTime(name: string): boolean {
  if (/^[\d\s:/-]+$/u.test(name)) return true;
  if (/^(?=.*\d)[0-9a-f]{7,}$/iu.test(name) || /^[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(name))
    return true;
  return /^(?:\/private)?\/(?:tmp|var\/folders)\//u.test(name);
}

const isVague = (name: string): boolean => name.trim().length < 2 || /[`\n]/u.test(name);

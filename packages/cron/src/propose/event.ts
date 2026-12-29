/**
 * Schedules that are no time in words: the name of an event, such as "when calendar_changed happens", and the five fields of cron. What
 * `scheduleText` says about an event is read back here.
 */
import { languageOf } from "../say.ts";
import { parseExpression } from "../schedule/expression.ts";
import type { Trigger } from "../schedule/moments.ts";
import { PhraseError } from "./errors.ts";
import { explain } from "./explain.ts";

const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
const NAME = "[a-z0-9_][a-z0-9_.-]*";
const NAMED = `(?:(?:the|το) )?(?:(?<said>event|γεγονός|συμβάν) )?(?:["“«'](?<quoted>[^"”»']+)["”»']|(?<bare>${NAME}))`;
const PHRASES = [
  new RegExp(
    `^(?:when|whenever|on|after|each time|every time) ${NAMED}(?<happens> (?:happens|comes|arrives))?$`,
    "iu",
  ),
  new RegExp(
    `^(?:όταν|κάθε φορά που|μετά από)(?<happens> (?:συμβεί|συμβαίνει|έρθει|έρχεται|γίνει|γίνεται))? ${NAMED}$`,
    "iu",
  ),
];
const FIELDS = /^\S+(?: \S+){4}$/;
const OF_FIELDS = /^[\d*][\d*/,-]* [\d*][\d*/,-]* /;

/** Nobody calls an event so. "When it happens" says nothing, and the rest are times that the reader of times does not know alone. */
const NO_NAMES = new Set([
  ...["it", "this", "that", "something", "anything", "nothing", "everything", "he", "she", "they"],
  ...["someone", "somebody", "anyone", "anybody", "everyone", "everybody", "nobody"],
  ...["now", "soon", "later", "time", "moment", "minute", "hour", "day"],
  ...["dawn", "dusk", "sunrise", "sunset", "christmas", "easter", "holidays"],
  ...["morning", "afternoon", "evening", "night", "lunch", "dinner", "week", "month", "year"],
  ...["spring", "summer", "autumn", "fall", "winter", "january", "february", "march", "april"],
  ...["may", "june", "july", "august", "september", "october", "november", "december"],
]);

/**
 * Null: it is something else, so whoever reads times reads it. `isTime` tells whether a word alone is one: nobody sends an event "monday", so a job
 * that waits for it would never run. Whoever has such an event writes its name in quotation marks.
 */
export function readOther(text: string, isTime: (word: string) => boolean): Trigger | null {
  const source = text
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(/^ | ?\.?$/gu, "");
  if (FIELDS.test(source) && OF_FIELDS.test(source))
    return { kind: "cron_expression", expression: parseExpression(source).text };
  for (const phrase of PHRASES) {
    const found = phrase.exec(source)?.groups;
    if (found === undefined) continue;
    const { said, quoted, bare = "", happens } = found;
    // Nobody writes a `_` or quotation marks into a time.
    if (quoted === undefined && !bare.includes("_")) {
      const word = bare.toLowerCase();
      // "On Monday" and "after lunch" name no event: without a word for it they are something else.
      if (said === undefined && (happens === undefined || NO_NAMES.has(word))) return null;
      if (isTime(word)) return null;
    }
    const event = quoted ?? bare;
    if (!EVENT.test(event))
      throw new PhraseError("event_name", explain("event_name", languageOf(text), event));
    return { kind: "event", event };
  }
  return null;
}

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

/** Null: it is something else, so whoever reads times reads it. */
export function readOther(text: string): Trigger | null {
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
    // "On Monday" and "after lunch" name no event: without a mark, a word for it or a `_` in it, it is something else.
    if (quoted === undefined && said === undefined && happens === undefined && !/_/.test(bare))
      return null;
    const event = quoted ?? bare;
    if (!EVENT.test(event))
      throw new PhraseError("event_name", explain("event_name", languageOf(text), event));
    return { kind: "event", event };
  }
  return null;
}

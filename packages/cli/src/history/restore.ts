/**
 * The last good state (Appendix J4): every live part as it was when the harness was last known to be well. It comes back in one step, without
 * a model, and also while every switch is off.
 */
import type { LastGood, LeftPart } from "@harness/protocol";
import { facts, type Look, localTime, wrapped } from "../show/look.ts";
import { isUnclear, unclearText } from "./status.ts";
import { EDITED } from "./undo.ts";
import type { Words } from "./words.ts";

/** What there is, and what a way back would move. `missing`: a line for each part in use whose files are gone. With one, no state is good. */
export function goodText(
  found: LastGood,
  words: Words,
  look: Look,
  missing: readonly string[] = [],
): string {
  const { state, since, due, back } = found;
  const waits = isUnclear(found)
    ? [unclearText(words, look)]
    : due === null
      ? []
      : [look.warn(wrapped(words.due, look.width))];
  const inLines = (text: string) => wrapped(text, look.width);
  const gone = missing.map((line) => look.warn(inLines(`! ${line}`)));
  if (state === null) return [inLines(words.noGood), ...gone].join("\n");
  const isAsGood = back !== null && back.parts.length + back.left.length === 0;
  return [
    look.strong(inLines(words.goodFrom(localTime(state.made_at), words.goodWhy[state.why]))),
    ...(since === null ? [] : [inLines(words.since(since.changes.length))]),
    ...waits,
    ...(back === null || (isAsGood && gone.length > 0) ? [] : [backText(back, words, look)]),
    ...gone,
  ].join("\n");
}

function backText(back: NonNullable<LastGood["back"]>, words: Words, look: Look): string {
  if (back.parts.length + back.left.length === 0) return words.asGood;
  return facts(
    [
      ...back.parts.map(
        ({ artifact_id, to_sha256 }) =>
          [
            `· ${artifact_id}`,
            to_sha256 === null ? words.isGone : `${words.goesTo}: ${to_sha256.slice(0, 12)}`,
          ] as const,
      ),
      ...back.left.map((one) => [`! ${one.artifact_id}`, whyLeft(one, words)] as const),
    ],
    look.width,
  );
}

const whyLeft = ({ code }: LeftPart, words: Words): string =>
  `${words.stays}: ${code === EDITED ? words.isEdited : words.isDamaged}`;

export function restoredText(
  done: { readonly parts: readonly unknown[]; readonly left: readonly LeftPart[] },
  words: Words,
  look: Look,
  missing: readonly string[] = [],
): string {
  const rows = done.left.map((one) => [`· ${one.artifact_id}`, whyLeft(one, words)] as const);
  return [
    look.good(words.restored(done.parts.length)),
    ...(done.left.length === 0
      ? []
      : [look.warn(words.restoredLeft(done.left.length)), facts(rows, look.width)]),
    ...missing.map((line) => look.warn(wrapped(`! ${line}`, look.width))),
  ].join("\n");
}

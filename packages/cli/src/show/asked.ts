/** A question of the model in words, and what the person means who types a number (plan §7.6). */
import type { AskedWords } from "@harness/tools";
import { type Look, wrapped } from "./look.ts";
import { everySign } from "./signs.ts";

/** The name of the event under which a question stands in the record of a run. */
export const ASKS = "asks";
/**
 * The question is over, with an answer or without. One is open at a time, and the next one begins after this. The result of its call says nothing
 * about that: it can come after the next question has begun, and that of a call that was refused is about no question at all.
 */
export const ASKS_OVER = "asks_over";

/** What a run hears from a person who gives no answer. It is a message of theirs, so it is in their language. */
export const NO_ANSWER = {
  en: "I give no answer to this question. Go on by your own judgement.",
  el: "Δεν απαντώ σε αυτή την ερώτηση. Συνέχισε με τη δική σου κρίση.",
} as const;

export function askedText({ question, choices }: AskedWords, look: Look): string {
  const rows = wrapped(everySign(question), look.width).split("\n");
  const list = choices.flatMap((choice, at) =>
    wrapped(everySign(choice), look.width - 5)
      .split("\n")
      .map((row, line) => `${line === 0 ? `  ${at + 1}. ` : "     "}${row}`),
  );
  return [look.strong("? the model asks you"), ...rows, ...list].join("\n");
}

/** A number of the list is the words of that choice, so the record says what was meant. Everything else stays as it was typed. */
export function choiceOf({ choices }: Pick<AskedWords, "choices">, typed: string): string {
  const number = /^\s*([1-9])\s*[.)]?\s*$/u.exec(typed)?.[1];
  return (number === undefined ? undefined : choices[Number(number) - 1]) ?? typed;
}

/** What stands in the record of a run, which another program may have written. */
export function askedIn(payload: { readonly [name: string]: unknown }): AskedWords | null {
  const { question, choices } = payload;
  if (typeof question !== "string" || question === "") return null;
  const list = Array.isArray(choices) ? choices.filter((one) => typeof one === "string") : [];
  return { question, choices: list };
}

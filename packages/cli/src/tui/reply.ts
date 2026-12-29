/** `/reply`: the next message is about one answer of before. Its beginning stands above the line until then. */
import { UsageError } from "../errors.ts";
import { type Language, languageOf } from "../history/language.ts";
import { answersOf, talkOf } from "../show/talk.ts";
import { aboutAnswer, beginningOf } from "../work/reply.ts";
import type { Desk } from "./desk.ts";

const WORDS = {
  en: {
    takes:
      "/reply takes the number of an answer, counted from the last one, as /copy does: /reply 2. /reply none takes it away",
    none: "there is no answer yet",
    only: (count: number) =>
      `this conversation has only ${count === 1 ? "one answer" : `${count} answers`}`,
    waits: (begins: string) =>
      `your next message is about this answer: “${begins}”. /reply none takes that away`,
    gone: "your next message is about no single answer",
  },
  el: {
    takes:
      "το /reply παίρνει τον αριθμό μιας απάντησης, από την τελευταία προς τα πίσω, όπως το /copy: /reply 2. Το /reply none το αφαιρεί",
    none: "δεν υπάρχει απάντηση ακόμη",
    only: (count: number) =>
      `αυτή η συνομιλία έχει μόνο ${count === 1 ? "μία απάντηση" : `${count} απαντήσεις`}`,
    waits: (begins: string) =>
      `το επόμενο μήνυμά σου αφορά αυτή την απάντηση: “${begins}”. Το /reply none το αφαιρεί`,
    gone: "το επόμενο μήνυμά σου δεν αφορά κάποια συγκεκριμένη απάντηση",
  },
} as const satisfies Record<Language, unknown>;

interface Meant {
  readonly sessionId: string;
  readonly answer: string;
  readonly nth: number;
}

/** Which answer the next message is about. It belongs to its conversation: in another one the number would mean another answer. */
export class Replies {
  #meant: Meant | null = null;

  /** The beginning of the answer, while a message is about to be about it. */
  aboutIn(sessionId: string | null): string | null {
    return this.#meant !== null && this.#meant.sessionId === sessionId
      ? beginningOf(this.#meant.answer)
      : null;
  }

  choose(meant: Meant | null): void {
    this.#meant = meant;
  }

  /** The words as they go out, once. */
  into(words: string, sessionId: string | null): string {
    const meant = this.#meant;
    this.#meant = null;
    return meant === null || meant.sessionId !== sessionId
      ? words
      : aboutAnswer(words, meant.answer, meant.nth);
  }
}

export async function reply(desk: Desk, typed: readonly string[]): Promise<void> {
  const words = WORDS[languageOf(desk.env)];
  const [word = "1", ...more] = typed;
  if (word === "none" && more.length === 0) {
    desk.replies.choose(null);
    desk.front.changed();
    return desk.say(words.gone);
  }
  if (more.length > 0 || !/^[1-9]\d{0,3}$/u.test(word)) throw new UsageError(words.takes);
  const { sessionId } = desk;
  if (sessionId === null) return desk.say(words.none);
  const answers = answersOf(await talkOf(await desk.kernel.system(), sessionId));
  const back = Number(word);
  const answer = answers[back - 1];
  if (answer === undefined)
    return desk.say(answers.length === 0 ? words.none : words.only(answers.length));
  desk.replies.choose({ sessionId, answer, nth: answers.length - back + 1 });
  desk.front.changed();
  // On the screen it stands above the line. Elsewhere it is said once.
  if (desk.front.takePicture === undefined) desk.say(words.waits(beginningOf(answer)));
}

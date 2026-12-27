/** The summary after a sleep, in English and in Greek: how long, what was skipped, what one run stands for, and which questions have expired. */
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import { localTime } from "../show/look.ts";
import type { Woken } from "./waking.ts";

const NAME = 80;
const QUESTION = 160;

interface Words {
  readonly head: (kind: Woken["kind"], from: string, at: string) => string;
  readonly skipped: string;
  readonly combined: string;
  readonly job: (name: string, missed: number, next: string | null) => string;
  readonly expired: string;
  readonly askAgain: string;
  readonly nothing: string;
  readonly notReached: string;
}

const ENGLISH: Words = {
  head: (kind, from, at) =>
    kind === "sleep"
      ? `The computer slept, or this program was stopped, from ${from} to ${at}.`
      : `The computer slept, or its clock was set, from ${from} to ${at}.`,
  skipped: "Skipped:",
  combined: "Runs once now for all that it missed:",
  job: (name, missed, next) =>
    `- "${name}": ${missed} ${missed === 1 ? "time" : "times"}. Next: ${next ?? "none"}`,
  expired: "These questions waited for you and have expired. Nothing of them was done:",
  askAgain: "What you still want has to be asked again.",
  nothing: "nothing was missed",
  notReached: "WhatsApp was not reached again yet. It goes on trying.",
};

const GREEK: Words = {
  head: (kind, from, at) =>
    kind === "sleep"
      ? `Ο υπολογιστής κοιμόταν, ή αυτό το πρόγραμμα ήταν σταματημένο, από ${from} έως ${at}.`
      : `Ο υπολογιστής κοιμόταν, ή άλλαξε η ώρα του, από ${from} σε ${at}.`,
  skipped: "Παραλείφθηκαν:",
  combined: "Τρέχει τώρα μία φορά για όσες έχασε:",
  job: (name, missed, next) =>
    `- «${name}»: ${missed} ${missed === 1 ? "φορά" : "φορές"}. Επόμενη: ${next ?? "καμία"}`,
  expired: "Αυτές οι ερωτήσεις σε περίμεναν και έληξαν. Τίποτα από αυτές δεν έγινε:",
  askAgain: "Ό,τι θέλεις ακόμη πρέπει να ζητηθεί ξανά.",
  nothing: "δεν χάθηκε τίποτα",
  notReached: "Το WhatsApp δεν απάντησε ακόμη. Συνεχίζει να προσπαθεί.",
};

const wordsOf = (language: Language): Words => (language === "el" ? GREEK : ENGLISH);

/** The message to the person, and the lines of the status. */
export function wakingText(woken: Woken, language: Language): string {
  const words = wordsOf(language);
  const lines = (combined: boolean) =>
    woken.skipped
      .filter((job) => job.combined === combined)
      .map(({ name, missed, next }) => words.job(oneLine(name, NAME), missed, next));
  const [skipped, combined] = [lines(false), lines(true)];
  const isQuiet = skipped.length + combined.length + woken.expired.length === 0;
  return [
    words.head(woken.kind, localTime(woken.from), localTime(woken.at)),
    ...(skipped.length === 0 ? [] : [words.skipped, ...skipped]),
    ...(combined.length === 0 ? [] : [words.combined, ...combined]),
    ...(woken.expired.length === 0
      ? []
      : [
          words.expired,
          ...woken.expired.map((summary) => `- ${oneLine(summary, QUESTION)}`),
          words.askAgain,
        ]),
    ...(isQuiet && woken.is_done ? [words.nothing] : []),
    ...(woken.channel === "not_reached" ? [words.notReached] : []),
  ].join("\n");
}

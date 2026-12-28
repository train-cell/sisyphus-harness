/** What the harness has tried for itself in a night, as lines for a person: one sentence, and each step with its time, its tokens and its end. */
import type { SiteNight, SiteNightStep } from "@harness/bff";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import { CURATED_SENTENCES } from "./curated.ts";

const NAME = 80;

interface NightWords {
  readonly what: Readonly<Record<string, string>>;
  readonly result: Readonly<Record<string, string>>;
  readonly attempts: (count: number) => string;
  readonly tokens: (count: string | null) => string;
  readonly dollars: (cost: string) => string;
  readonly minutes: (count: string) => string;
  readonly sameCritic: string;
  readonly goesOn: string;
  /** The code of the engine says why there is none. */
  readonly noChange: (code: string) => string;
}

const WORDS: Readonly<Record<Language, NightWords>> = {
  en: {
    what: { reproduce: "showed the weakness again", propose: "proposed a change", prove: "proof" },
    result: {
      ...{ shown: "it is there", not_shown: "it did not show", proposed: "one change" },
      ...{ accept: "passed", reject: "refused", defer: "undecided or waits" },
      ...{ stopped: "stopped, goes on later", failed: "cannot go on", none: "no word yet" },
    },
    attempts: (count) => `${count} attempts`,
    tokens: (count) => `${count ?? "unknown"} tokens`,
    dollars: (cost) => `$${cost}`,
    minutes: (count) => `${count} min`,
    sameCritic: "judged by the same model, because no other one is measured",
    goesOn: "It was stopped, and a later night goes on with it.",
    noChange: (code) => `none (${code})`,
  },
  el: {
    what: { reproduce: "ξαναέδειξε την αδυναμία", propose: "πρότεινε αλλαγή", prove: "απόδειξη" },
    result: {
      ...{ shown: "υπάρχει", not_shown: "δεν ξαναφάνηκε", proposed: "μία αλλαγή" },
      ...{ accept: "πέρασε", reject: "απορρίφθηκε", defer: "αναποφάσιστη ή περιμένει" },
      ...{ stopped: "σταμάτησε, συνεχίζει αργότερα", none: "ακόμα καμία απάντηση" },
      failed: "δεν μπορεί να συνεχίσει",
    },
    attempts: (count) => `${count} δοκιμές`,
    tokens: (count) => `${count ?? "άγνωστα"} tokens`,
    dollars: (cost) => `$${cost}`,
    minutes: (count) => `${count} λεπτά`,
    sameCritic: "την έκρινε το ίδιο μοντέλο, γιατί κανένα άλλο δεν έχει μετρηθεί",
    goesOn: "Σταμάτησε, και συνεχίζει μια επόμενη νύχτα.",
    noChange: (code) => `καμία (${code})`,
  },
};

export function nightLines(night: SiteNight, language: Language): string[] {
  return [
    sentenceOf(night, language),
    ...(night.curated === undefined ? [] : [oneLine(night.curated[language], CURATED_SENTENCES)]),
    ...night.steps.map((step) => stepLine(step, language)),
  ];
}

/** The sentence of the engine. A night that was killed has none. */
export const sentenceOf = ({ said }: SiteNight, language: Language): string =>
  said[language] === "" ? WORDS[language].goesOn : oneLine(said[language], CURATED_SENTENCES);

function stepLine(step: SiteNightStep, language: Language): string {
  const words = WORDS[language];
  const { what, about, part, seconds, attempts, tokens, cost_usd, result, why, critic_is_another } =
    step;
  const count = new Intl.NumberFormat(language === "el" ? "el-GR" : "en-US");
  const end = words.result[result] ?? words.noChange(result);
  return [
    `${words.what[what] ?? what} (${oneLine(part ?? about, NAME)}): ${end}${why === null ? "" : `, ${oneLine(why, NAME)}`}`,
    ...(seconds === null ? [] : [words.minutes(count.format(Math.ceil(seconds / 60)))]),
    ...(attempts === null ? [] : [words.attempts(attempts)]),
    ...(what === "propose" ? [] : [words.tokens(tokens === null ? null : count.format(tokens))]),
    ...(cost_usd === null || cost_usd === 0 ? [] : [words.dollars(cost_usd.toFixed(2))]),
    ...(critic_is_another === false ? [words.sameCritic] : []),
  ].join(" · ");
}

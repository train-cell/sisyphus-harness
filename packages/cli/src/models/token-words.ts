/** What `models tokens` and the doctor say about the count of the tokens, in both languages. */
import { CONTEXT_FLAGS } from "@harness/context";
import { BRAND, commandLine } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { facts, type Look } from "../show/look.ts";
import type { ModelTokens } from "./tokens.ts";

type Why = Exclude<ModelTokens["why"], null>;

const EN = {
  counted: "Counted",
  learned: "Learned",
  use: "In use",
  worth: "Worth it",
  exactly: "with the tokenizer file of the model",
  fromLetters: "from the letters alone",
  fromPairs: "from the letters, corrected by what the provider has counted before",
  wrong: (percent: string) => `, wrong by ${percent} on average`,
  requests: (count: string) => `from ${count} requests`,
  wouldBe: (percent: string, margin: string) =>
    `wrong by ${percent} on average. The limit lies ${margin} above the count`,
  yes: "yes",
  why: {
    exact: "not needed: the tokenizer file of the model is here",
    too_few: "no: too few requests yet. It takes at least 40",
    too_soon: "no: all requests are of a few days. It takes 8 days, or 200 requests",
    disagree: "no: the numbers of the provider contradict each other",
    not_better: "no: on requests that it had not seen, it was not good enough",
    above_bound: "no: a request had more tokens than the new limit",
    drifted: "no: the model counts in another way than before, so the plain count is used again",
    refused: "no: the provider refused a request that would have had room",
    switched_off: "no: it is switched off",
  } satisfies Record<Why, string>,
  times: (count: number) =>
    count === 1
      ? "1 time in the last 30 days the plain count was in the way"
      : `${count} times in the last 30 days the plain count was in the way`,
  never: "in the last 30 days the plain count was never in the way",
  parts: (nearFull: number, refused: number, tooEarly: number) =>
    `wrong by more than 10% near the end of the window: ${nearFull}, refused as too long: ${refused}, conversation shortened too early: ${tooEarly}`,
  none: "No model is set up.",
};

const EL: typeof EN = {
  counted: "Μέτρηση",
  learned: "Έμαθε",
  use: "Σε χρήση",
  worth: "Αξίζει;",
  exactly: "με το αρχείο tokenizer του μοντέλου",
  fromLetters: "μόνο από τα γράμματα",
  fromPairs: "από τα γράμματα, διορθωμένα με όσα μέτρησε ως τώρα ο πάροχος",
  wrong: (percent) => `, με μέσο λάθος ${percent}`,
  requests: (count) => `από ${count} αιτήματα`,
  wouldBe: (percent, margin) =>
    `μέσο λάθος ${percent}. Το όριο είναι ${margin} πάνω από τη μέτρηση`,
  yes: "ναι",
  why: {
    exact: "δεν χρειάζεται: το αρχείο tokenizer του μοντέλου είναι εδώ",
    too_few: "όχι: τα αιτήματα είναι ακόμα λίγα. Χρειάζονται τουλάχιστον 40",
    too_soon: "όχι: όλα τα αιτήματα είναι από λίγες μέρες. Χρειάζονται 8 μέρες ή 200 αιτήματα",
    disagree: "όχι: οι αριθμοί του παρόχου δεν συμφωνούν μεταξύ τους",
    not_better: "όχι: σε αιτήματα που δεν είχε δει, δεν ήταν αρκετά καλή",
    above_bound: "όχι: ένα αίτημα είχε περισσότερα tokens από το νέο όριο",
    drifted: "όχι: το μοντέλο μετράει αλλιώς από πριν, οπότε ισχύει πάλι η απλή μέτρηση",
    refused: "όχι: ο πάροχος αρνήθηκε ένα αίτημα που θα χωρούσε",
    switched_off: "όχι: είναι κλειστή",
  },
  times: (count) =>
    count === 1
      ? "1 φορά τις τελευταίες 30 μέρες η απλή μέτρηση στάθηκε εμπόδιο"
      : `${count} φορές τις τελευταίες 30 μέρες η απλή μέτρηση στάθηκε εμπόδιο`,
  never: "τις τελευταίες 30 μέρες η απλή μέτρηση δεν στάθηκε ποτέ εμπόδιο",
  parts: (nearFull, refused, tooEarly) =>
    `λάθος πάνω από 10% κοντά στο τέλος του παραθύρου: ${nearFull}, άρνηση επειδή ήταν μεγάλο: ${refused}, συνομιλία που μίκρυνε νωρίς: ${tooEarly}`,
  none: "Δεν έχει στηθεί κανένα μοντέλο.",
};

/** A name with other letters than these is quoted for the shell. */
const PLAIN = /^[\w./:@+-]+$/;

/** The command that switches it on for one model. It is never typed by the program. */
export const switchOn = (modelId: string): string =>
  `${BRAND.command} flags set ${CONTEXT_FLAGS.calibrated_counts.flag_id} on --model ${PLAIN.test(modelId) ? modelId : commandLine([modelId])}`;

export function tokensText(all: readonly ModelTokens[], language: Language, look: Look): string {
  const words = language === "el" ? EL : EN;
  const place = language === "el" ? "el-GR" : "en-US";
  const percent = (value: number) =>
    `${value.toLocaleString(place, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  if (all.length === 0) return words.none;
  const one = (told: ModelTokens): string => {
    const { error_before_pct: before, error_after_pct: after, margin_pct: margin } = told;
    const wrong = before === null ? "" : words.wrong(percent(before));
    const counted =
      told.why === "exact"
        ? words.exactly
        : told.in_use
          ? words.fromPairs
          : `${words.fromLetters}${wrong}`;
    const requests = words.requests(told.pairs.toLocaleString(place));
    const learned =
      after === null || margin === null
        ? requests
        : `${requests}: ${words.wouldBe(percent(after), percent(margin))}`;
    const { near_full, refused, too_early } = told.worth;
    const worth =
      told.worth_it === 0
        ? words.never
        : `${words.times(told.worth_it)} (${words.parts(near_full, refused, too_early)})`;
    const rows = [
      [words.counted, counted],
      [words.learned, learned],
      [words.use, told.why === null ? words.yes : words.why[told.why]],
      ...(told.why === "exact" ? [] : [[words.worth, worth] as const]),
    ] as const;
    return [
      look.strong(told.name),
      facts(rows, look.width - 2).replaceAll(/^/gm, "  "),
      ...(told.why === "switched_off" && told.is_ready
        ? [look.quiet(`  → ${switchOn(told.model_id)}`)]
        : []),
    ].join("\n");
  };
  return all.map(one).join("\n\n");
}

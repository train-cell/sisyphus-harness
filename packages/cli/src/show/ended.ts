/** What a person reads when a run has ended for a reason that they can do something about, most of all by the provider of its model. */
import { BRAND, type JsonValue } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import { holdsText } from "../work/limit-wait.ts";
import { localTime } from "./look.ts";

const C = BRAND.command;
const LATER = {
  en: `It can pass by itself. Go on later where it stopped: ${C} run --continue "go on"`,
  el: `Μπορεί να περάσει μόνο του. Συνέχισε αργότερα από εκεί που σταμάτησε: ${C} run --continue "συνέχισε"`,
};

/** By the reason in the receipt (`retry/policy.ts`). A reason that is not here says all that there is to say. */
const NEXT: Readonly<Record<string, Readonly<Record<Language, string>>>> = {
  request_too_large: {
    en: `The conversation is longer than this model reads at once, also after its older results were cut short. Make it shorter with /compact in the terminal, begin a new one, or take a model that reads more: ${C} models`,
    el: `Η συνομιλία είναι μεγαλύτερη από όσα διαβάζει μαζί αυτό το μοντέλο, ακόμη και αφού κόπηκαν τα παλιά αποτελέσματα. Μίκρυνέ την με /compact στο τερματικό, άρχισε καινούργια, ή πάρε μοντέλο που διαβάζει περισσότερα: ${C} models`,
  },
  provider_quota: {
    en: `This provider takes nothing more until somebody pays, raises the limit there, or the time of the limit is over. Another model: ${C} models use NAME`,
    el: `Αυτός ο πάροχος δεν δέχεται άλλα, ώσπου κάποιος να πληρώσει, να ανεβάσει εκεί το όριο ή να λήξει ο χρόνος του ορίου. Άλλο μοντέλο: ${C} models use ΟΝΟΜΑ`,
  },
  provider_refused: {
    en: `The provider does not take the request as it is, so asking again changes nothing. Its words say what is wrong: the key (${C} key set NAME), or the model and what it can do (${C} models).`,
    el: `Ο πάροχος δεν δέχεται το αίτημα όπως είναι, οπότε δεν αλλάζει κάτι αν ξαναρωτηθεί. Τα λόγια του λένε τι φταίει: το κλειδί (${C} key set ΟΝΟΜΑ), ή το μοντέλο και όσα μπορεί (${C} models).`,
  },
  provider_stopped: {
    en: `The provider ended the answer by a rule of its own. Say it in another way, or take another model: ${C} models use NAME`,
    el: `Ο πάροχος έκοψε την απάντηση με δικό του κανόνα. Πες το αλλιώς, ή πάρε άλλο μοντέλο: ${C} models use ΟΝΟΜΑ`,
  },
  provider_unreachable: {
    en: `Nobody answered at the address of the provider. Does its server run, and is there a network? ${C} doctor looks. Then go on where it stopped: ${C} run --continue "go on"`,
    el: `Κανείς δεν απάντησε στη διεύθυνση του παρόχου. Τρέχει ο διακομιστής του, και υπάρχει δίκτυο; Το ελέγχει το ${C} doctor. Μετά συνέχισε από εκεί που σταμάτησε: ${C} run --continue "συνέχισε"`,
  },
  ...Object.fromEntries(
    ["rate_limit", "overloaded", "error", "timeout"].map((kind) => [`provider_${kind}`, LATER]),
  ),
  answer_cut: LATER,
  check_failed: {
    en: `Go on where it stopped: ${C} run --continue "repair what the check found". How many times a failed check goes back to the model by itself, before a run ends: ${C} flags set runtime.check_repair NUMBER`,
    el: `Συνέχισε από εκεί που σταμάτησε: ${C} run --continue "διόρθωσε όσα βρήκε ο έλεγχος". Πόσες φορές γυρίζει μόνος του στο μοντέλο ένας έλεγχος που απέτυχε, πριν τελειώσει η εκτέλεση: ${C} flags set runtime.check_repair ΑΡΙΘΜΟΣ`,
  },
  effect_unknown: {
    en: `Nobody knows whether its last action has happened. Look at the place itself first: this run is over and is not resumed. Then go on in its conversation: ${C} run --continue "go on"`,
    el: `Κανείς δεν ξέρει αν έγινε η τελευταία της ενέργεια. Κοίτα πρώτα εκεί που θα γινόταν: αυτή η εκτέλεση τελείωσε και δεν ξαναρχίζει. Μετά συνέχισε στη συνομιλία της: ${C} run --continue "συνέχισε"`,
  },
  rules_invalid: {
    en: `Your own file of rules, config/rules.toml, is wrong since this run began, so the kernel refuses every call. What is wrong: ${C} rules. Repair it or move it away, and then go on where it stopped: ${C} run --continue "go on"`,
    el: `Το δικό σου αρχείο κανόνων, config/rules.toml, έχει λάθος από τότε που άρχισε αυτή η εκτέλεση, γι' αυτό ο πυρήνας αρνείται κάθε κλήση. Τι λάθος έχει: ${C} rules. Διόρθωσέ το ή βάλ' το αλλού, και μετά συνέχισε από εκεί που σταμάτησε: ${C} run --continue "συνέχισε"`,
  },
  calls_refused: {
    en: `One call after the other was not allowed, by a rule or because nobody is here, so the run has ended before its last turn. After how many it ends: ${C} flags set run.refused_calls NUMBER`,
    el: `Η μία κλήση μετά την άλλη δεν επιτράπηκε, από κανόνα ή επειδή δεν είναι κανείς εδώ, γι' αυτό η εκτέλεση τελείωσε πριν από τον τελευταίο της γύρο. Μετά από πόσες τελειώνει: ${C} flags set run.refused_calls ΑΡΙΘΜΟΣ`,
  },
};

/** What a person can do about the reason for which a run has ended, or null. */
export const nextStep = (
  reason: string | null | undefined,
  language: Language = "en",
): string | null =>
  reason != null && Object.hasOwn(NEXT, reason) ? (NEXT[reason]?.[language] ?? null) : null;

const WAITS = { en: "The run waits.", el: "Η εκτέλεση περιμένει." };

/** The event `retry` of a run that waits for the end of a limit. Before it stands which key is not there, when that is a reason for it. */
export function waitLine(
  payload: { readonly [name: string]: JsonValue | undefined },
  language: Language = "en",
): string {
  const { until, wait_ms } = payload;
  const holds = holdsText(Date.parse(String(until)), Number(wait_ms), language);
  const next = takeoverLine(payload, language);
  return [...(next === null ? [] : [next]), holds, WAITS[language]].join(". ");
}

const LEAVE = {
  en: (count: number) =>
    `the request was too large: ${count === 1 ? "1 picture has" : `${count} pictures have`} left the conversation, and it goes out once more`,
  el: (count: number) =>
    `το αίτημα ήταν πολύ μεγάλο: ${count === 1 ? "1 εικόνα έφυγε" : `${count} εικόνες έφυγαν`} από τη συνομιλία, και ξαναστέλνεται`,
};

/** The event `retry` of a request out of which pictures have left. Null for any other one. */
export const leftLine = (
  { pictures_left }: { readonly [name: string]: JsonValue | undefined },
  language: Language = "en",
): string | null =>
  typeof pictures_left === "number" && pictures_left > 0 ? LEAVE[language](pictures_left) : null;

const LIMITS = {
  en: {
    until: (key: string, when: string) =>
      `your key "${key}" is at a limit of the provider until ${when}`,
    spent: (key: string) =>
      `your key "${key}" is at a limit of the provider, and it does not say until when`,
    gone: (key: string) => `your key "${key}" is not there (${C} key status ${key})`,
    next: (key: string) => `"${key}" goes on`,
  },
  el: {
    until: (key: string, when: string) =>
      `το κλειδί σου "${key}" έφτασε σε όριο του παρόχου ως ${when}`,
    spent: (key: string) =>
      `το κλειδί σου "${key}" έφτασε σε όριο του παρόχου, χωρίς να λέει ως πότε`,
    gone: (key: string) => `το κλειδί σου "${key}" δεν υπάρχει (${C} key status ${key})`,
    next: (key: string) => `Συνεχίζει το "${key}"`,
  },
};

/** A rule of ours or the kernel has kept the request here. */
const isNotSent = (reason: unknown): boolean => reason === "provider_not_allowed";

/** The event `retry` of a request that goes on with another key of the same provider. Null for any other one. */
export function takeoverLine(
  { key, instead_of, rests_until, reason }: { readonly [name: string]: JsonValue | undefined },
  language: Language = "en",
): string | null {
  if (typeof key !== "string" || typeof instead_of !== "string") return null;
  const words = LIMITS[language];
  const why = isNotSent(reason)
    ? words.gone(instead_of)
    : typeof rests_until === "string"
      ? words.until(instead_of, localTime(rests_until))
      : words.spent(instead_of);
  return `${why}. ${words.next(key)}`;
}

const MOST_LETTERS = 400;
const SAID = {
  en: {
    provider: (number: string) => `the provider refuses${number}`,
    ours: "the request was not sent",
    key: (name: string) => `, with your key "${name}"`,
  },
  el: {
    provider: (number: string) => `ο πάροχος αρνείται${number}`,
    ours: "το αίτημα δεν στάλθηκε",
    key: (name: string) => `, με το κλειδί σου "${name}"`,
  },
};

/** The event `refused` of the record as one line. The words in it are those of a stranger, and the record has them without credentials. */
export function refusalLine(
  { reason, status, said, key }: { readonly [name: string]: JsonValue | undefined },
  language: Language = "en",
): string {
  const words = SAID[language];
  const number = typeof status === "number" && status >= 400 ? ` (HTTP ${status})` : "";
  // A request that is too large without an answer of the provider was held back here.
  const isOurs = isNotSent(reason) || (reason === "request_too_large" && number === "");
  const head =
    (isOurs ? words.ours : words.provider(number)) +
    (typeof key === "string" ? words.key(key) : "");
  return typeof said === "string" ? `${head}: ${oneLine(said, MOST_LETTERS)}` : head;
}

/** One line for a limit that comes near, in the person's language (plan §14). The terminal, the plain output and the receipt say the same line. */
import type { JsonValue } from "@harness/protocol";
import type { NearLimit } from "@harness/runtime";
import type { Language } from "../history/language.ts";

type Said = Pick<NearLimit, "limit" | "what" | "percent" | "spent" | "most">;

const WHAT: Record<Language, Record<NearLimit["what"], string>> = {
  en: { tokens: "tokens", money: "money" },
  el: { tokens: "tokens", money: "χρημάτων" },
};

/** Of whom the limit is. */
const OF: Record<Language, Record<NearLimit["limit"], string>> = {
  en: {
    run: "of this run",
    provider: "that you allow this provider for a day",
    day: "that you allow for a day",
    month: "that you allow for a month",
  },
  el: {
    run: "αυτής της εκτέλεσης",
    provider: "που επιτρέπεις σε αυτόν τον πάροχο για μια μέρα",
    day: "που επιτρέπεις για μια μέρα",
    month: "που επιτρέπεις για έναν μήνα",
  },
};

function amount(value: number, what: NearLimit["what"], language: Language): string {
  const locale = language === "el" ? "el-GR" : "en-US";
  if (what === "tokens") return new Intl.NumberFormat(locale).format(value);
  const digits = value > 0 && value < 0.01 ? 4 : 2;
  const shown = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  return `$${new Intl.NumberFormat(locale, shown).format(value)}`;
}

export function nearText({ limit, what, percent, spent, most }: Said, language: Language): string {
  const [now, all] = [amount(spent, what, language), amount(most, what, language)];
  const [name, whose] = [WHAT[language][what], OF[language][limit]];
  return language === "el"
    ? `Έχει χρησιμοποιηθεί το ${percent}% των ${name} ${whose}: ${now} από ${all}`
    : `${percent}% of the ${name} ${whose} ${what === "money" ? "is" : "are"} used: ${now} of ${all}`;
}

/** What an event of the record says about a limit. Null when it says something else, or something that nobody can read. */
export function nearIn(payload: {
  readonly [name: string]: JsonValue | undefined;
}): NearLimit | null {
  const { phase, limit, what, step, percent, spent, most } = payload;
  if (phase !== "near_limit") return null;
  const isKnown =
    typeof limit === "string" &&
    Object.hasOwn(OF.en, limit) &&
    typeof what === "string" &&
    Object.hasOwn(WHAT.en, what) &&
    [step, percent, spent, most].every((one) => typeof one === "number");
  return isKnown ? ({ limit, what, step, percent, spent, most } as NearLimit) : null;
}

/** The last that a run has said about each limit, out of its events. */
export function lastNear(all: readonly NearLimit[]): NearLimit[] {
  return [...new Map(all.map((near) => [`${near.limit} ${near.what}`, near])).values()];
}

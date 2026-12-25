/** What the trials of the harness have cost and what came of them (plan §10.5, H8). Tokens, dollars and minutes stand side by side. */
import type { EvolutionAccounts, MonthResult, Spent } from "@harness/protocol";
import { type Look, localTime, table, wrapped } from "../show/look.ts";
import { type AnyChange, idOf, shortChange, whatOf } from "./changes.ts";
import type { Language } from "./language.ts";
import { type Words, wordsIn } from "./words.ts";

const EXEMPT = " *";
const NOT_YET = "-";

export function accountsText(
  told: EvolutionAccounts,
  changes: readonly AnyChange[],
  language: Language,
  look: Look,
): string {
  const words = wordsIn(language);
  if (told.accounts.length === 0) return words.noTrials;
  const numbers = new Numbers(language, words);
  const { last_30_days, since_last_costs, accounts, judged_from, pause } = told;
  const minutes = accounts.reduce((sum, one) => sum + one.reading_minutes, 0);
  const isEarly = pause === null && judged_from !== null && Date.parse(judged_from) > Date.now();
  const quiet = (text: string) => look.quiet(wrapped(text, look.width));
  return [
    monthText(words.lastDays, last_30_days, numbers, look),
    ...(since_last_costs === null
      ? []
      : [
          monthText(
            // The months of the kernel begin in UTC, and west of it the day before would stand here.
            words.sinceMonth(since_last_costs.from_utc.slice(0, 10)),
            since_last_costs,
            numbers,
            look,
          ),
        ]),
    ...(pause === null ? [] : [pauseText(words, look)]),
    ...(isEarly ? [quiet(words.judgedFrom(numbers.day(judged_from)))] : []),
    [
      look.strong(words.trials),
      table([words.trialHead, ...rowsOf(told, changes, numbers)], look.width),
      ...(accounts.some((one) => one.exempt_reason !== null) ? [quiet(words.exempt)] : []),
      ...(minutes > 0 ? [quiet(words.estimated(numbers.of(minutes)))] : []),
    ].join("\n"),
  ].join("\n\n");
}

export const pauseText = (words: Words, look: Look): string =>
  [look.warn(wrapped(`! ${words.paused}`, look.width)), look.quiet(words.letItTry)].join("\n");

function monthText(name: string, month: MonthResult, numbers: Numbers, look: Look): string {
  const { words } = numbers;
  const amount = numbers.amount(month);
  const [text, tone] =
    month.result > 0
      ? [words.paidOff(amount), look.good]
      : month.result < 0
        ? [words.lost(amount), look.bad]
        : [words.even, look.quiet];
  const rows = [
    ["", words.spent, numbers.both(month.spent)],
    ["", words.saved, numbers.both(month.saved)],
    ["", words.result, tone(text)],
  ];
  return [look.strong(name), table(rows, look.width)].join("\n");
}

function rowsOf(
  { accounts }: EvolutionAccounts,
  changes: readonly AnyChange[],
  numbers: Numbers,
): string[][] {
  const { words } = numbers;
  const names = new Map(changes.map((one) => [idOf(one), whatOf(one, words)]));
  return accounts.map(({ candidate_id: id, artifact_id, exempt_reason, cost, saving }) => [
    id === null ? NOT_YET : shortChange(id),
    numbers.both(cost) + (exempt_reason === null ? "" : EXEMPT),
    saving === null
      ? NOT_YET
      : `${numbers.of(saving.each.tokens)} x ${numbers.of(saving.tasks)} = ${numbers.of(saving.saved.tokens)}`,
    id === null ? words.noChangeCame(artifact_id) : (names.get(id) ?? artifact_id),
  ]);
}

class Numbers {
  readonly words: Words;
  readonly #place: string;

  constructor(language: Language, words: Words) {
    this.words = words;
    this.#place = language === "el" ? "el-GR" : "en-US";
  }

  of(value: number): string {
    return value.toLocaleString(this.#place, { maximumFractionDigits: 0 });
  }

  /** Both measures, never their sum. Local work costs nothing, so it shows no dollars. A price that nobody knows is not nothing. */
  both({ tokens, cost_usd, is_cost_known }: Spent): string {
    const text = this.#tokens(tokens);
    if (cost_usd === 0) return is_cost_known ? text : `${text}, ${this.words.noPrice}`;
    const usd = this.#usd(cost_usd);
    return `${text}, ${is_cost_known ? usd : this.words.atLeast(usd)}`;
  }

  /** By how much the month was better or worse, in the measure that decides. */
  amount({ measure, result }: MonthResult): string {
    const much = Math.abs(result);
    return measure === "usd" ? this.#usd(much) : this.#tokens(much);
  }

  /** The word is the same in both languages. */
  #tokens(value: number): string {
    return `${this.of(value)} tokens`;
  }

  day(utc: string): string {
    return localTime(utc).slice(0, 10);
  }

  #usd(value: number): string {
    // Less than a cent is not nothing.
    return `$${value.toFixed(value < 0.1 ? 4 : 2)}`;
  }
}

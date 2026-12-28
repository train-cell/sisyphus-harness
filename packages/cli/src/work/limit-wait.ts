/**
 * Whether a run waits for the end of a limit that its provider has named (plan §7.1). By itself a run waits two minutes at most. More than that
 * is a word of the person: before the run, with `--wait-for-limit`, or at the terminal, when the limit is there.
 */
import { BRAND } from "@harness/protocol";
import type { LimitWait } from "@harness/runtime";
import { type Given, numberOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { duration, localTime } from "../show/look.ts";
import type { Caps } from "./budget.ts";

const HOUR = 3_600_000;
/** What `--wait-for-limit` means without a number. */
export const USUAL_WAIT_HOURS = 6;
/** The longest time of a contract: 30 days. */
const MOST_HOURS = 720;
const C = BRAND.command;

export const LIMIT_WAIT_HELP = `  --wait-for-limit [HOURS]  when the provider takes nothing more and says until when, the run waits, all in all at most so many hours
                      (${USUAL_WAIT_HOURS}). It keeps its model and its budget, and ${C} cancel ends it. Without it the run ends then, or asks you at the terminal`;

/** What the person has allowed for the whole task, in milliseconds. Undefined: nothing was said. */
export function limitWaitIn(given: Given): number | undefined {
  const hours = numberOf(given, "wait-for-limit");
  if (hours === undefined) return undefined;
  if (hours === 0 || hours > MOST_HOURS)
    throw new UsageError(`--wait-for-limit is from 1 to ${MOST_HOURS} hours`);
  return hours * HOUR;
}

/**
 * The limits of a run that may wait: its time grows by the wait, or the time that is meant for work would be over before the limit is. A time
 * that the person has named is the whole time, and nothing is added. `usual` is the time without a wait: a conversation that goes on has the
 * limits of its last run, which can have a wait in them already.
 */
export function withLimitWait(
  caps: Caps,
  { waitMs, usual, isNamed }: { waitMs: number | undefined; usual: Caps; isNamed: boolean },
): Caps {
  const { max_wall_ms: now } = caps;
  if (waitMs === undefined || isNamed || now === undefined) return caps;
  const most = Math.min((usual.max_wall_ms ?? now) + waitMs, MOST_HOURS * HOUR);
  return { ...caps, max_wall_ms: Math.max(now, most) };
}

const WORDS = {
  en: {
    until: (when: string, long: string) => `until ${when} (${long})`,
    holds: (until: string) => `the provider takes nothing more ${until}`,
    short: `This run may not last that long. Go on then: ${C} run --continue "go on". Or let a run wait: ${C} run --wait-for-limit HOURS`,
    over: "This task has waited as long as you have allowed.",
    alone: `Go on then: ${C} run --continue "go on". Or let a run wait: ${C} run --wait-for-limit HOURS`,
    may: (until: string) => `wait ${until}, and go on with the same model and the same budget`,
  },
  el: {
    until: (when: string, long: string) => `ως τις ${when} (${long})`,
    holds: (until: string) => `ο πάροχος δεν δέχεται τίποτε άλλο ${until}`,
    short: `Αυτή η εκτέλεση δεν επιτρέπεται να κρατήσει τόσο. Συνέχισε τότε: ${C} run --continue "συνέχισε". Ή άσε μια εκτέλεση να περιμένει: ${C} run --wait-for-limit ΩΡΕΣ`,
    over: "Αυτή η εργασία περίμενε όσο επέτρεψες.",
    alone: `Συνέχισε τότε: ${C} run --continue "συνέχισε". Ή άσε μια εκτέλεση να περιμένει: ${C} run --wait-for-limit ΩΡΕΣ`,
    may: (until: string) =>
      `να περιμένει ${until} και να συνεχίσει με το ίδιο μοντέλο και το ίδιο όριο`,
  },
} as const;

/** "until 2026-12-28 17:30 (3 h 2 min)", for the lines of a run too. */
export const untilText = (untilMs: number, waitMs: number, language: Language = "en"): string =>
  WORDS[language].until(localTime(new Date(untilMs).toISOString()), duration(waitMs));

/** What the run says while it waits. */
export const holdsText = (untilMs: number, waitMs: number, language: Language = "en"): string =>
  WORDS[language].holds(untilText(untilMs, waitMs, language));

export interface WaitAsking {
  readonly note: (text: string) => void;
  readonly language?: Language | undefined;
  /** Null: nobody sits here who could say yes. */
  readonly ask: ((summary: string, reason: string) => Promise<boolean>) | null;
}

/** The waits of one task, for all its agents together: when several of them wait for the same limit, it is one wait. */
export class LimitWaits {
  #left: number;
  /** The end of the last limit for which the task may wait. */
  #until = 0;
  /** The end of the last one for which the person has said no. */
  #refused = 0;
  #last: Promise<unknown> = Promise.resolve();
  readonly #isSaid: boolean;

  constructor(mostMs: number | undefined) {
    this.#left = mostMs ?? 0;
    this.#isSaid = mostMs !== undefined;
  }

  /** One after the other: agents that wait for the same limit at the same time are one question for the person. */
  may(wait: LimitWait, asking: WaitAsking): Promise<boolean> {
    const mine = this.#last.then(() => this.#may(wait, asking));
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #may(
    { untilMs, waitMs, fits }: LimitWait,
    { note, ask, language = "en" }: WaitAsking,
  ): Promise<boolean> {
    const words = WORDS[language];
    const holds = holdsText(untilMs, waitMs, language);
    if (!fits) {
      note(`${holds}. ${words.short}`);
      return false;
    }
    const from = Math.max(untilMs - waitMs, this.#until);
    const more = Math.max(0, untilMs - from);
    if (more <= this.#left) {
      this.#left -= more;
      this.#until = Math.max(this.#until, untilMs);
      return true;
    }
    if (ask !== null) {
      if (untilMs <= this.#refused) return false;
      const yes = await ask(words.may(untilText(untilMs, waitMs, language)), holds);
      if (yes) this.#until = Math.max(this.#until, untilMs);
      else this.#refused = untilMs;
      return yes;
    }
    note(`${holds}. ${this.#isSaid ? `${words.over} ` : ""}${words.alone}`);
    return false;
  }
}

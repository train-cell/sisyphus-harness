/** What a month of tasks has cost, in words. */
import type { MethodResults } from "@harness/protocol";
import type { CostGroup, CostReport, Counted } from "@harness/router";
import type { Added } from "../work/adds.ts";
import { count, duration, type Look, table, wrapped } from "./look.ts";
import { addsText } from "./why.ts";

export interface CostsTold {
  /** The first day that counts, or null when nothing was ever kept. */
  readonly since: string | null;
  readonly report: CostReport;
  /** False when there were more tasks than can be added up here. */
  readonly isWhole: boolean;
  /** Work that belongs to no single task. */
  readonly shared: { readonly tokens: number | null; readonly usd: number | null };
  /** Tokens of requests whose use nobody has said in full. They count with the most that it can be, and so does their cost. */
  readonly at_most_tokens: number;
  /** A day later than today that the clock has said before, or null. The limits count all use since then. */
  readonly later_day: string | null;
  readonly limits: MethodResults["guards.owner_budget"]["limits"];
  /** The requests of this month by the key that went with them, where a provider has had more than one. */
  readonly keys: MethodResults["guards.owner_budget"]["keys"];
  /** Of the newest task. */
  readonly adds: readonly Added[] | null;
}

/** Never "$0": local work takes power and time, and nobody has given it a price (plan §11.3). */
export const NO_PRICE = "no price";
const LOCAL_WORK =
  "No price: a model on this computer did it. It takes power and time, and nobody bills that.";

const HEAD = ["kind", "tries", "finished", "read", "written", "cost", "a finished one"];

export function costsText(told: CostsTold, look: Look): string {
  const { report, since, isWhole, shared, adds, at_most_tokens, later_day, keys } = told;
  const { all, groups, allInUsdPerVerified } = report;
  if (all.tries === 0) return "No task has begun in this month.";
  const quiet = (text: string) => look.quiet(wrapped(text, look.width));
  const lines = [
    look.strong(`Since ${since}${isWhole ? "" : ", the newest tasks only"}`),
    table([HEAD, ...[...groups, ...(groups.length > 1 ? [all] : [])].map(rowOf)], look.width),
    quiet(
      all.cacheShare === null
        ? "How much came from the cache of the provider is not known."
        : `${Math.round(all.cacheShare * 100)}% of what was read came from the cache of the provider.`,
    ),
  ];
  if (all.unpriced > 0) lines.push(quiet(LOCAL_WORK));
  if (at_most_tokens > 0)
    lines.push(
      quiet(
        `${count(at_most_tokens, "token")} of this month are of requests that did not say what they have used, and count with the most that it can be.`,
      ),
    );
  if (later_day !== null)
    lines.push(
      look.warn(
        wrapped(
          `! The clock of this computer once said ${later_day}. Your limits count all use since then. If it was wrong, add that day to wrong_days in config/limits.json.`,
          look.width,
        ),
      ),
    );
  if (shared.tokens === null || shared.tokens > 0) {
    const tokens = shared.tokens === null ? "unknown" : count(shared.tokens, "token");
    // Tokens that nobody has billed are work of a model on this computer.
    const money = shared.usd === 0 && shared.tokens !== 0 ? NO_PRICE : usdText(shared.usd);
    const whole =
      all.unpriced > 0 || allInUsdPerVerified === null
        ? ""
        : ` With it a finished task costs ${usdText(allInUsdPerVerified)}.`;
    lines.push(quiet(`Work that belongs to no single task: ${tokens}, ${money}.${whole}`));
  }
  for (const [provider, all] of Map.groupBy(keys, ({ provider_id }) => provider_id)) {
    const each = all.map(({ key, requests }) => `${key} ${count(requests, "request")}`);
    lines.push(quiet(`Keys of ${provider} this month: ${each.join(", ")}.`));
  }
  if (adds !== null) lines.push(quiet(`The newest task had ${addsText(adds)}.`));
  return lines.join("\n");
}

function rowOf(group: CostGroup): string[] {
  const { taskClass, tries, verified, inputFresh, inputCached, output } = group;
  const read = {
    sum: inputFresh.sum + inputCached.sum,
    unknown: Math.max(inputFresh.unknown, inputCached.unknown),
  };
  return [
    taskClass.replaceAll("_", " "),
    `${tries}`,
    `${verified}`,
    knownText(read, numberText),
    knownText(output, numberText),
    moneyText(group),
    verified === 0
      ? "none"
      : `${group.unpriced > 0 ? NO_PRICE : usdText(group.usdPerVerified)}, ${timeText(group)}`,
  ];
}

/** The money that is known, and that a part of the work has no price: `$0.0200, 3 without a price`. */
function moneyText({ usd, unpriced, tries }: CostGroup): string {
  if (unpriced === 0) return knownText(usd, usdText);
  return unpriced === tries ? NO_PRICE : `${knownText(usd, usdText)}, ${unpriced} without a price`;
}

const timeText = ({ msPerVerified }: CostGroup): string =>
  msPerVerified === null ? "unknown time" : duration(msPerVerified);

const numberText = (value: number): string => value.toLocaleString("en-US");

/** What is known, and that a part is missing: `12,000 and more`. */
function knownText({ sum, unknown }: Counted, words: (sum: number) => string): string {
  if (unknown === 0) return words(sum);
  return sum === 0 ? "unknown" : `${words(sum)} and more`;
}

const usdText = (usd: number | null): string =>
  usd === null ? "unknown cost" : `$${usd.toFixed(usd === 0 ? 0 : 4)}`;

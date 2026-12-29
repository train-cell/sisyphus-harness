/** What `sessions stats` says on the screen: the totals, then the projects and the models. Unknown is said as unknown, never as 0. */
import { BRAND } from "@harness/protocol";
import type { Counted } from "@harness/router";
import type { Ends, Group, Summary } from "../work/stats.ts";
import { NO_PRICE } from "./costs.ts";
import { count, duration, facts, type Look, table, wrapped } from "./look.ts";

/** So many days stand on the screen. */
const MOST_DAYS = 14;
const BAR = 10;

export interface StatsTold extends Summary {
  readonly days: number;
  readonly since: string;
}

export function statsText(told: StatsTold, look: Look): string {
  const { days, runs } = told;
  if (runs === 0)
    return look.quiet(
      wrapped(`No run in the last ${days} days. Begin with: ${BRAND.command} run "…"`, look.width),
    );
  const lines = [
    look.strong(
      `Last ${days} days: ${count(runs, "run")} in ${count(told.conversations, "conversation")}`,
    ),
    facts(
      [
        ["Ended", endsText(told.ends)],
        ["Time", shown(told.time_ms, duration, runs)],
        ["Tokens", shown(told.tokens, tokensText, runs)],
        ["Money", moneyOf(told)],
      ],
      look.width,
    ),
  ];
  lines.push(look.strong("By day"), ...dayLines(told.by_day, look));
  if (told.projects.length > 0)
    lines.push(look.strong("By project"), ...groupLines(told.projects, look));
  if (told.models.length > 0) lines.push(look.strong("By model"), ...groupLines(told.models, look));
  return lines.join("\n");
}

/** One line for each day. The bar compares the runs, and whoever listens hears the numbers alone. */
function dayLines(days: readonly Group[], look: Look): string[] {
  const shownDays = days.slice(0, MOST_DAYS);
  const most = Math.max(...shownDays.map(({ runs }) => runs));
  const bar = (runs: number) =>
    look.speaks === true
      ? []
      : ["█".repeat(Math.max(1, Math.round((runs / most) * BAR))).padEnd(BAR)];
  const rows = shownDays.map(({ label, runs, tokens, usd, unpriced }) => [
    ...[label, ...bar(runs), count(runs, "run")],
    `${atLeast(tokens, tokensText, "tokens", runs)}, ${unpriced === runs ? NO_PRICE : atLeast(usd, usdText, "money", runs)}`,
  ]);
  const earlier = days.length - shownDays.length;
  const more = `${count(earlier, "earlier day")} with runs: --json has them`;
  return [
    table(rows, look.width),
    ...(earlier === 0 ? [] : [look.quiet(wrapped(more, look.width))]),
  ];
}

/** The same as `shown` with less room: how many runs are unknown stands above, for all days together. */
function atLeast(
  { sum, unknown }: Counted,
  of: (sum: number) => string,
  what: string,
  runs: number,
): string {
  if (unknown >= runs) return `${what} unknown`;
  return unknown === 0 ? of(sum) : `at least ${of(sum)}`;
}

const groupLines = (groups: readonly Group[], look: Look): string[] =>
  groups.map((group) =>
    facts(
      [
        [
          group.label,
          `${count(group.runs, "run")} in ${count(group.conversations, "conversation")}. ${endsText(group.ends)}. Time ${shown(group.time_ms, duration, group.runs)}, tokens ${shown(group.tokens, tokensText, group.runs)}, money ${moneyOf(group)}`,
        ],
      ],
      look.width,
    ),
  );

/** A sum, and how many runs are not in it. A total that nobody knows at all is unknown. */
function shown(counted: Counted, of: (sum: number) => string, runs: number): string {
  if (counted.unknown === 0) return of(counted.sum);
  if (counted.unknown >= runs) return "unknown";
  return `${of(counted.sum)}, unknown for ${count(counted.unknown, "run")}`;
}

/** Work of a model on this computer has no price, and that is said and never shown as $0. */
function moneyOf({ usd, unpriced, runs }: Pick<Group, "usd" | "unpriced" | "runs">): string {
  if (unpriced === 0) return shown(usd, usdText, runs);
  if (unpriced === runs) return `${NO_PRICE}, a model on this computer`;
  return `${shown(usd, usdText, runs - unpriced)}, no price for ${count(unpriced, "run")} on this computer`;
}

const tokensText = (sum: number): string => count(sum, "token");
const usdText = (usd: number): string => (usd === 0 ? "$0" : `$${usd.toFixed(4)}`);

const ENDED_WORDS: readonly [keyof Ends, string][] = [
  ["succeeded", "succeeded"],
  ["undone", "not done for want of an answer"],
  ["failed", "failed"],
  ["cancelled", "cancelled"],
  ["budget_exhausted", "out of budget"],
  ["open", "still open"],
];

/** How the runs ended, only the kinds with a count. */
export const endsText = (ends: Ends): string => {
  const parts = ENDED_WORDS.filter(([key]) => ends[key] > 0).map(
    ([key, words]) => `${ends[key]} ${words}`,
  );
  return parts.length === 0 ? "none ended" : parts.join(", ");
};

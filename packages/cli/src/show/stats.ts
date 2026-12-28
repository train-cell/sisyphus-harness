/** What `sessions stats` says on the screen: the totals, then the projects and the models. Unknown is said as unknown, never as 0. */
import { BRAND } from "@harness/protocol";
import type { Counted } from "@harness/router";
import type { Ends, Group, Summary } from "../work/stats.ts";
import { count, duration, facts, type Look, wrapped } from "./look.ts";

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
        ["Money", shown(told.usd, usdText, runs)],
      ],
      look.width,
    ),
  ];
  if (told.projects.length > 0)
    lines.push(look.strong("By project"), ...groupLines(told.projects, look));
  if (told.models.length > 0) lines.push(look.strong("By model"), ...groupLines(told.models, look));
  return lines.join("\n");
}

const groupLines = (groups: readonly Group[], look: Look): string[] =>
  groups.map((group) =>
    facts(
      [
        [
          group.label,
          `${count(group.runs, "run")} in ${count(group.conversations, "conversation")}. ${endsText(group.ends)}. Time ${shown(group.time_ms, duration, group.runs)}, tokens ${shown(group.tokens, tokensText, group.runs)}, money ${shown(group.usd, usdText, group.runs)}`,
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

const tokensText = (sum: number): string => count(sum, "token");
const usdText = (usd: number): string => (usd === 0 ? "$0" : `$${usd.toFixed(4)}`);

const ENDED_WORDS: readonly [keyof Ends, string][] = [
  ["succeeded", "succeeded"],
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

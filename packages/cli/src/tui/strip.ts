/** The lines around the conversation. When there is no room for all of it, what matters least goes first, and never half a number. */

import { cells, duration, fit } from "../show/look.ts";
import type { Caps } from "../work/budget.ts";
import type { Mode } from "../work/contract.ts";
import { FACTS, type Fact } from "./settings.ts";
import type { Theme } from "./theme.ts";
import type { Spent } from "./view.ts";

/** As the person types it. */
export const MODE_NAMES: Readonly<Record<Mode, string>> = {
  ask: "ask",
  plan: "plan",
  worktree: "worktree",
  accept_edits: "accept-edits",
};

export interface Place {
  /** What the person calls this conversation. */
  readonly name?: string | null;
  readonly project: string;
  readonly branch: string | null;
  readonly mode: Mode;
  /** `provider/model`, or null when none is set up. */
  readonly model: string | null;
  readonly isLocal: boolean;
  readonly isBackground: boolean;
}

/** A part of a line. The one with the lowest worth goes first. */
interface Part {
  readonly text: string;
  readonly worth: number;
  /** The fact of the line that this part shows. The person may leave it out, and set the order. A warning has none, so it always stands there. */
  readonly fact?: Fact;
  readonly paint?: (text: string) => string;
}

/** The parts that the file chooses, in the order it gives them. */
function chosen(parts: readonly Part[], shown: readonly Fact[]): Part[] {
  const at = (part: Part) => (part.fact === undefined ? shown.length : shown.indexOf(part.fact));
  return parts
    .filter(({ fact }) => fact === undefined || shown.includes(fact))
    .sort((a, b) => at(a) - at(b));
}

export function headLine(place: Place, theme: Theme, shown: readonly Fact[] = FACTS): string {
  const { name = null, project, branch, mode, model, isLocal, isBackground } = place;
  const room = Math.max(6, Math.floor(theme.width * 0.4));
  return joined(
    chosen(
      [
        ...(name === null
          ? []
          : [{ text: fit(name, room), worth: 8, fact: "project" as const, paint: theme.strong }]),
        { text: fit(project, room), worth: 10, fact: "project", paint: theme.strong },
        ...(branch === null
          ? []
          : [{ text: fit(branch, room), worth: 7, fact: "branch" as const }]),
        { text: MODE_NAMES[mode], worth: 9, fact: "mode", paint: theme.amber },
        ...(isBackground ? [{ text: "background", worth: 8, fact: "background" as const }] : []),
        ...(model === null
          ? [{ text: "no model", worth: 6, paint: theme.warn }]
          : [
              { text: fit(model, 40), worth: 5, fact: "model" as const },
              isLocal
                ? {
                    text: "on this computer",
                    worth: 3,
                    fact: "locality" as const,
                    paint: theme.quiet,
                  }
                : {
                    text: "NOT on this computer",
                    worth: 6,
                    paint: theme.warn,
                  },
            ]),
      ],
      shown,
    ),
    theme,
  );
}

export interface Budget {
  readonly spent: Spent;
  readonly caps: Caps;
  readonly elapsedMs: number;
  /** False for a model of this computer without one. Then no money can run out. */
  readonly hasPrice: boolean;
  readonly context: { readonly used: number | null; readonly window: number | null } | null;
  /** So long until `/again` begins the same words once more. */
  readonly againMs?: number | null;
}

export function budgetLine(
  { spent, caps, elapsedMs, hasPrice, context, againMs = null }: Budget,
  theme: Theme,
  shown: readonly Fact[] = FACTS,
) {
  const { max_tokens: tokens, max_turns: turns, max_wall_ms: wall, max_cost_usd: cost } = caps;
  const isNarrow = theme.width < 60;
  const left = (limit: number, used: number) => Math.max(0, limit - used);
  const guess = spent.isCounted ? "" : isNarrow ? "~" : "about ";
  const used = `${guess}${short(spent.tokens)}${isNarrow ? "" : " tokens"}`;
  const time = isNarrow ? `${Math.round(elapsedMs / 60_000)} min` : duration(elapsedMs);
  const parts: Part[] = [
    {
      text:
        tokens == null
          ? `${guess}${short(spent.tokens)} tokens`
          : isNarrow
            ? `${used}/${short(tokens)} tok`
            : `${used}, ${short(left(tokens, spent.tokens))} left`,
      worth: 10,
      fact: "tokens",
    },
    { text: costText(spent, cost ?? null, hasPrice), worth: 8, fact: "money" },
    ...(turns == null
      ? []
      : [{ text: `turn ${spent.turns} of ${turns}`, worth: 5, fact: "turn" as const }]),
    ...(wall == null
      ? []
      : [
          {
            text: `${time} of ${duration(wall).replace(/ 0 s$/, "")}`,
            worth: 4,
            fact: "time" as const,
          },
        ]),
    ...(context?.used == null || context.window === null
      ? []
      : [
          {
            text: `context ${Math.round((100 * context.used) / context.window)}%`,
            worth: 6,
            fact: "context" as const,
          },
        ]),
    ...(againMs === null ? [] : [{ text: `again in ${untilText(againMs)}`, worth: 9 }]),
  ];
  return theme.quiet(joined(chosen(parts, shown), theme));
}

/** Whole minutes, and seconds in the last one. */
const untilText = (ms: number): string => {
  if (ms < 60_000) return `${Math.max(1, Math.ceil(ms / 1_000))} s`;
  const minutes = Math.ceil(ms / 60_000);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`.replace(" 0 min", "");
};

function costText(spent: Spent, limit: number | null, hasPrice: boolean): string {
  if (!hasPrice) return "no price";
  if (!spent.isCostKnown) return "cost unknown";
  const digits = spent.cost > 0 && spent.cost < 0.01 ? 4 : 2;
  const used = `$${spent.cost.toFixed(digits)}`;
  return limit === null
    ? used
    : `${used}, $${Math.max(0, limit - spent.cost).toFixed(digits)} left`;
}

export interface Activity {
  readonly activity: string;
  readonly elapsedMs: number;
  readonly frame: number;
  readonly isStill: boolean;
  readonly how: "here" | "background" | "stopping";
  /** The key that stops the task, as it is called on the screen. */
  readonly stopKey?: string;
}

/** The boulder rolls while something works. */
const ROLLING = ["◐", "◓", "◑", "◒"] as const;

export function activityLine(given: Activity, theme: Theme): string {
  const { activity, elapsedMs, frame, isStill, how, stopKey = "Esc" } = given;
  const sign = isStill ? "●" : (ROLLING[frame % ROLLING.length] ?? "●");
  const time = duration(Math.floor(elapsedMs / 1000) * 1000).replace(".0 s", " s");
  const ends: Part[] = [
    { text: how === "stopping" ? "stopping" : time, worth: how === "stopping" ? 9 : 8 },
    how === "here"
      ? { text: `${stopKey} stops it`, worth: 5 }
      : how === "background"
        ? { text: "in the background, it goes on without you", worth: 5 }
        : { text: `${stopKey} again leaves`, worth: 6 },
  ];
  const least = Math.min(24, Math.floor(theme.width / 2));
  const end = joined(ends, { ...theme, width: Math.max(0, theme.width - least - 5) });
  const room = theme.width - 2 - (end === "" ? 0 : cells(end) + 3);
  return `${theme.amber(sign)} ${fit(activity, room)}${end === "" ? "" : theme.quiet(` · ${end}`)}`;
}

/** Three digits are enough to see how much it is. */
export function short(value: number): string {
  const [amount, unit] =
    value >= 1_000_000
      ? [value / 1_000_000, "M"]
      : value >= 1_000
        ? [value / 1_000, "k"]
        : [value, ""];
  return `${Number(amount.toPrecision(3))}${unit}`;
}

const BETWEEN = " · ";

function joined(parts: readonly Part[], theme: Theme): string {
  const kept = [...parts];
  const width = () =>
    kept.reduce((sum, { text }) => sum + cells(text) + BETWEEN.length, -BETWEEN.length);
  while (kept.length > 1 && width() > theme.width) {
    const least = Math.min(...kept.map(({ worth }) => worth));
    kept.splice(
      kept.findIndex(({ worth }) => worth === least),
      1,
    );
  }
  if (width() > theme.width) return fit(kept[0]?.text ?? "", theme.width);
  return kept.map(({ text, paint }) => (paint ?? ((same: string) => same))(text)).join(BETWEEN);
}

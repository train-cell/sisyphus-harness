import type { Run } from "@harness/bff/wire";
import type { Format } from "../ui/format.ts";
import type { Words } from "../words/en.ts";
import type { Timeline } from "./timeline.ts";

/** What is left of the limits. Where a model has no price, no money can run out. */
export function leftOf(
  run: Run,
  { spent, model }: Pick<Timeline, "spent" | "model">,
  now: number,
  words: Words,
  format: Format,
): string {
  const { max_turns, max_tokens, max_wall_ms, max_cost_usd } = run.contract.caps;
  const { strip } = words;
  const about = spent.isCounted ? "" : `${strip.about} `;
  const parts = [
    ...(max_turns === undefined ? [] : [strip.turns(Math.max(0, max_turns - spent.turns))]),
    ...(max_tokens === undefined
      ? []
      : [`${about}${strip.tokens(format.short(Math.max(0, max_tokens - spent.tokens)))}`]),
    ...(max_cost_usd === undefined
      ? []
      : model.hasPrice
        ? [`${about}${format.money(Math.max(0, max_cost_usd - spent.cost))}`]
        : [words.agents.noPrice]),
    ...(max_wall_ms === undefined
      ? []
      : [format.duration(Math.max(0, Date.parse(run.created_at) + max_wall_ms - now))]),
  ];
  return parts.join(" · ") || strip.noLimit;
}

/** What the requests of one task were for, in words (plan §15 "What each receipt shows"). What nobody measured is said, and is never a zero. */
import type { RunCosts, Tokens } from "@harness/bff";
import { oneLine } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import { count, duration, type Look, table, wrapped } from "./look.ts";

const HEAD = ["for", "requests", "tokens", "time of the models"];
const NAMES: Readonly<Record<keyof RunCosts["shares"], string>> = {
  work: "useful work",
  planning: "planning",
  retries: "retries",
  checks: "checks by a model",
  learning: "learning",
};
const NOT_MEASURED = "not measured";

export function runCostsText(costs: RunCosts, look: Look): string {
  const { shares, repeated, commands, first_word_ms, decisions, is_open, is_cut, runs } = costs;
  const quiet = (text: string) => look.quiet(wrapped(text, look.width));
  const rows = Object.entries(NAMES).map(([duty, name]) => {
    const { requests, ms, ...tokens } = shares[duty as keyof typeof NAMES];
    if (requests === 0) return [name, "none", "", ""];
    return [name, `${requests}`, tokensText(tokens), ms === null ? NOT_MEASURED : took(ms)];
  });
  const told = runs === 1 ? shortId(costs) : `${shortId(costs)} and ${runs - 1} below it`;
  return [
    look.strong(`Run ${told}${is_open ? ", so far" : ""}`),
    table([HEAD, ...rows, ["repeated context", "", tokensText(repeated), ""]], look.width),
    quiet(
      repeated.unmeasured === 0
        ? "Repeated context is what the server of the model has read again from its cache."
        : `Repeated context is what the server of the model has read again from its cache. ${count(repeated.unmeasured, "request")} did not say it, and what was repeated in them stands in the other rows.`,
    ),
    quiet(
      commands.count === 0
        ? "The harness ran no check."
        : `The harness ran ${count(commands.count, "check")}: ${commands.ms === null ? "the time was not measured" : took(commands.ms)}.`,
    ),
    quiet(
      `Time to the first word: ${first_word_ms === null ? NOT_MEASURED : took(first_word_ms)}.`,
    ),
    ...(is_cut
      ? [
          look.warn(
            wrapped(
              "! Not everything could be read, so this is the least that it can be.",
              look.width,
            ),
          ),
        ]
      : []),
    ...decisions.map(({ duty, model, reason }) =>
      quiet(`${NAMES[duty]}: ${oneLine(model, 200)}. ${oneLine(reason, 400)}`),
    ),
  ].join("\n");
}

/** What was measured is never written as 0, also when it is shorter than the smallest time that is written. */
const took = (ms: number): string => (ms < 50 ? "< 0.1 s" : duration(ms));

function tokensText({ tokens, unmeasured }: Tokens): string {
  if (tokens === null) return NOT_MEASURED;
  const known = tokens.toLocaleString("en-US");
  return unmeasured === 0 ? known : `${known} and more`;
}

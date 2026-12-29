/** What the requests of one task were for, in words (plan §15 "What each receipt shows"). What nobody measured is said, and is never a zero. */
import type { CacheMiss, RunCosts, Tokens } from "@harness/bff";
import { oneLine } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import { count, duration, type Look, localTime, table, wrapped } from "./look.ts";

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
  const { shares, repeated, commands, first_word_ms, decisions } = costs;
  const { is_open, is_cut, runs, misses, takeovers } = costs;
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
    ...misses.flatMap((miss) => missText(miss).map((line) => quiet(line))),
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
    ...takeovers.map(({ key, instead_of, reason, until }) => {
      const limit = `at a limit of the provider${until === null ? "" : ` until ${localTime(until)}`}`;
      const why = reason === "provider_not_allowed" ? "not there" : limit;
      return quiet(`The key "${key}" went on for "${instead_of}", which was ${why}.`);
    }),
    ...decisions.map(({ duty, model, reason }) =>
      quiet(`${NAMES[duty]}: ${oneLine(model, 200)}. ${oneLine(reason, 400)}`),
    ),
  ].join("\n");
}

/** What the record knows of one request that read less from the cache than the one before it (plan 7.3). Nothing here is a guess. */
export function missText(miss: CacheMiss): string[] {
  const lines = [
    `Request ${miss.turn} read ${miss.fewer.toLocaleString("en-US")} tokens fewer from the cache than the request before it.`,
  ];
  if (miss.causes.length > 0)
    lines.push(`Changed in front of it: ${miss.causes.map(causeText).join(", ")}.`);
  else if (miss.complete) lines.push("Nothing in front of it changed that the harness knows of.");
  if (!miss.complete) lines.push("Some of what stood in front of the requests is not known.");
  if (miss.paused_ms !== null && miss.paused_ms >= 60_000)
    lines.push(
      `${Math.round(miss.paused_ms / 60_000)} minutes passed between the two requests. The harness does not know how long the provider keeps its cache.`,
    );
  return lines;
}

const CAUSE_NAMES = {
  model: "the model",
  effort: "the effort",
  rules: "the instructions",
  tools: "the tools",
  shorter: "the conversation became shorter",
} as const;
const causeText = (cause: CacheMiss["causes"][number]): string =>
  cause.kind === "earlier"
    ? `message ${cause.message} of the conversation`
    : CAUSE_NAMES[cause.kind];

/** What was measured is never written as 0, also when it is shorter than the smallest time that is written. */
const took = (ms: number): string => (ms < 50 ? "< 0.1 s" : duration(ms));

function tokensText({ tokens, unmeasured }: Tokens): string {
  if (tokens === null) return NOT_MEASURED;
  const known = tokens.toLocaleString("en-US");
  return unmeasured === 0 ? known : `${known} and more`;
}

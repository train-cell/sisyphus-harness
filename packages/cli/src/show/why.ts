/** Why a run went as it did: who did the work, what it had, what it used of its limits, and what it did not do. */
import type { ContractTypes } from "@harness/protocol";
import type { Told, TurnContext } from "../commands/inspect.ts";
import type { Story } from "../work/story.ts";
import { count, duration, type Look, wrapped } from "./look.ts";
import { costText } from "./receipt.ts";
import { contextText } from "./story.ts";

type Usage = ContractTypes["Usage"];

export function whyText(told: Told, context: TurnContext | null, look: Look): string {
  const list = (title: string, lines: readonly string[]) =>
    lines.length === 0
      ? []
      : [[look.strong(title), ...lines.map((line) => bullet(line, look))].join("\n")];
  return [
    ...list("Model", modelLines(told)),
    ...list("What it was given", givenLines(told.story)),
    ...(context === null ? [] : [contextText(context, look)]),
    ...list("What it used", useLines(told)),
    ...list("What did not happen", leftLines(told)),
  ].join("\n\n");
}

const bullet = (line: string, look: Look): string => {
  const [first = "", ...rest] = wrapped(line, look.width - 2).split("\n");
  return [`· ${first}`, ...rest.map((one) => `  ${one}`)].join("\n");
};

function modelLines({ run, story }: Told): string[] {
  const { local_only, allowed_providers } = run.contract.privacy;
  return [
    story.setup === null
      ? "this run did not write down its model"
      : `${story.setup.model}: the one that you have chosen. Nothing changes it on the way`,
    local_only
      ? "nothing left this computer"
      : `what the run read could go to: ${allowed_providers.join(", ")}`,
  ];
}

function givenLines({ setup, follows }: Story): string[] {
  if (setup === null) return [];
  return [
    ...(follows === null
      ? []
      : [`the conversation up to turn ${follows.turn}, from the runs before it`]),
    ...(setup.own_instructions > 0
      ? [`your own words for every project (${count(setup.own_instructions, "file")})`]
      : []),
    setup.instructions.length === 0
      ? "no words of the project: it has no AGENTS.md or CLAUDE.md"
      : `the words of the project: ${setup.instructions.join(", ")}`,
    ...(setup.skills.length > 0
      ? [`the names of ${count(setup.skills.length, "skill")}: ${setup.skills.join(", ")}`]
      : []),
    `${count(setup.tools.length, "tool")}: ${setup.tools.join(", ")}`,
    ...(setup.on_the_shelf.length > 0
      ? [
          `only the names of ${count(setup.on_the_shelf.length, "more tool")}, to save tokens: ${setup.on_the_shelf.join(", ")}`,
        ]
      : []),
  ];
}

function useLines({ run, story }: Told): string[] {
  const { caps } = run.contract;
  const usage = run.receipt?.usage ?? null;
  const ended = run.receipt?.finished_utc ?? run.updated_at;
  const started = run.receipt?.started_utc ?? run.created_at;
  const time = Math.max(0, Date.parse(ended) - Date.parse(started));
  const tokens = usage === null ? null : tokensOf(usage);
  const of = (limit: string | null) => (limit === null ? ", no limit" : ` of ${limit}`);
  return [
    `${count(story.turns.length, "turn")}${of(caps.max_turns === undefined ? null : `${caps.max_turns}`)}`,
    `${tokens === null ? "tokens unknown" : count(tokens, "token")}${of(caps.max_tokens === undefined ? null : caps.max_tokens.toLocaleString("en-US"))}`,
    ...(usage === null ? [] : cacheLine(usage)),
    `${duration(time)}${of(caps.max_wall_ms === undefined ? null : duration(caps.max_wall_ms))}`,
    ...(usage === null ? [] : [costText(usage)]),
  ];
}

function tokensOf(usage: Usage): number | null {
  const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens: out } = usage;
  return fresh === null || out === null ? null : fresh + (cached ?? 0) + out;
}

function cacheLine({ input_uncached_tokens: fresh, input_cached_tokens: cached }: Usage): string[] {
  if (fresh === null || cached === null || fresh + cached === 0) return [];
  const part = Math.round((100 * cached) / (fresh + cached));
  return [`${part}% of what the model read came from the cache of the provider`];
}

/** What a person would not see from the result alone. */
function leftLines({ run, story }: Told): string[] {
  const calls = story.turns.flatMap((turn) => turn.calls);
  const failed = Map.groupBy(
    calls.filter(({ ok }) => ok === false),
    ({ tool, code }) => `${tool}: ${code ?? "failed"}`,
  );
  const shortened = story.turns.filter((turn) => turn.was_shortened).length;
  const retries = story.turns.flatMap((turn) => turn.retries);
  const unknown = run.receipt?.outstanding_effects ?? [];
  const missing = run.receipt?.checks.filter(({ outcome }) => outcome !== "passed") ?? [];
  return [
    ...[...failed].map(([what, same]) => `${what} (${count(same.length, "call")})`),
    ...(story.questions.length > 0
      ? [`${count(story.questions.length, "question")} went to a person: see them with review`]
      : []),
    ...(retries.length > 0
      ? [
          `${count(retries.length, "request")} did not come through and was sent again: ${[...new Set(retries)].join(", ").replaceAll("_", " ")}`,
        ]
      : []),
    ...(shortened > 0 ? [`the conversation was shortened ${count(shortened, "time")}`] : []),
    ...(story.repairs > 0
      ? [`a failed check went back to the model ${count(story.repairs, "time")}`]
      : []),
    ...missing.map(
      ({ check_id, outcome, detail }) =>
        `check ${check_id} ${outcome.replaceAll("_", " ")}: ${detail}`,
    ),
    ...unknown.map(({ kind, target }) => `nobody knows what became of ${kind} ${target}`),
  ];
}

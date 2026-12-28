/** Why a run went as it did: who did the work, what it had, what it used of its limits, and what it did not do. */
import { BRAND, type ContractTypes, type RouteRecord } from "@harness/protocol";
import type { UsedPart } from "../parts/in-use.ts";
import { wayText } from "../team/ways.ts";
import type { Added } from "../work/adds.ts";
import type { Story } from "../work/story.ts";
import type { Told, TurnContext } from "../work/turns.ts";
import { limitText } from "./events.ts";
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

function modelLines({ run, story, routes, next_run_id }: Told): string[] {
  const { local_only, allowed_providers } = run.contract.privacy;
  return [
    ...(story.took_over === null
      ? []
      : [`it took over from run ${story.took_over.run_id}: ${story.took_over.notice}`]),
    ...(routes.length > 0
      ? routes.flatMap(routeLines)
      : [
          story.outside !== null
            ? `${story.outside.worker} was to do this, a program of somebody else. You have given it this part`
            : story.setup === null
              ? "this run did not write down its model"
              : `${story.setup.model}. The reason is in no record`,
        ]),
    ...(next_run_id === null ? [] : [`another model went on with the task in run ${next_run_id}`]),
    ...(story.way === null
      ? []
      : [wayText(story.way, story.setup?.planner ?? null, story.setup?.model ?? "its model")]),
    local_only
      ? "nothing left this computer"
      : `what the run read could go to: ${allowed_providers.join(", ")}`,
  ];
}

/** Read from the record as it was written before the work. Nothing is worked out again. */
function routeLines({ decision, charged }: RouteRecord): string[] {
  const { eligible, refused = [], selected, reason, shadow_choice, estimate } = decision;
  const nameOf = (id: string) => {
    const route = eligible.find(({ route_id }) => route_id === id);
    return route === undefined ? id : `${route.provider_id}/${route.model_id}`;
  };
  const others = eligible.filter(({ route_id }) => route_id !== selected);
  const kind = [
    decision.task_class.replaceAll("_", " "),
    ...(decision.language === undefined ? [] : [LANGUAGES[decision.language]]),
    ...(decision.project_type === undefined || decision.project_type === "none"
      ? []
      : [decision.project_type]),
    ...(decision.preference === undefined ? [] : [decision.preference]),
  ].join(", ");
  return [
    reason,
    `the task was seen as: ${kind}`,
    ...(others.length === 0
      ? []
      : [`it could also have been ${others.map((one) => optionText(one, nameOf)).join(", ")}`]),
    ...refused.map(({ name, reasons }) => `not ${name}: ${reasons.join("; ")}`),
    ...(shadow_choice === undefined || shadow_choice === selected
      ? []
      : [`the rules on trial would have taken ${nameOf(shadow_choice)}`]),
    ...(estimate === undefined
      ? []
      : [
          `the first request was expected to have ${count(estimate.input_tokens_low, "token")} to ${count(estimate.input_tokens_high, "token")}${moneyText(estimate.cost_usd_high)}`,
        ]),
    ...(charged.attempts === 0
      ? []
      : [
          `${count(charged.attempts, "request")} counted against your limits: ${count(charged.tokens, "token")}${chargeText(charged)}`,
        ]),
  ];
}

/** The most that requests can have cost is told as that, and never as their cost. */
function chargeText({ uncertain, cost_usd, cost_usd_at_most }: RouteRecord["charged"]): string {
  if (cost_usd !== null) return moneyText(cost_usd);
  if (cost_usd_at_most === null) return ", cost unknown";
  const most = `$${cost_usd_at_most.toFixed(4)}`;
  return `, cost unknown, at most ${most}: ${count(uncertain, "request")} did not say what was used`;
}

const LANGUAGES = { el: "in Greek", en: "in English", mixed: "in Greek and English" } as const;

type Option = RouteRecord["decision"]["eligible"][number];

const optionText = ({ route_id, estimate }: Option, nameOf: (id: string) => string): string => {
  const cost = estimate?.cost_usd_high ?? null;
  return cost === null || cost === 0
    ? nameOf(route_id)
    : `${nameOf(route_id)} (first request up to $${cost.toFixed(4)})`;
};

const moneyText = (usd: number | null): string =>
  usd === null || usd === 0 ? "" : `, $${usd.toFixed(4)}`;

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
    ...(setup.all_off === true
      ? ["every switch was off (--all-off), and nothing counted that this harness has learned"]
      : []),
    ...(setup.stays_home === true
      ? ["nothing of it was to leave this computer (--local-only)"]
      : []),
    ...((setup.parts ?? []).length > 0 ? [learnedText(setup.parts ?? [])] : []),
    ...(setup.tools.length === 0
      ? []
      : [`${count(setup.tools.length, "tool")}: ${setup.tools.join(", ")}`]),
    ...(setup.on_the_shelf.length > 0
      ? [
          `only the names of ${count(setup.on_the_shelf.length, "more tool")}, to save tokens: ${setup.on_the_shelf.join(", ")}`,
        ]
      : []),
    ...(setup.adds === undefined ? [] : [addsText(setup.adds)]),
  ];
}

/** The parts of the harness itself, each with the version that this run had. */
const learnedText = (parts: readonly UsedPart[]): string =>
  `what this harness has learned: ${parts.map(partText).join(", ")}`;
const partText = ({ id, sha256, arm, is_edited }: UsedPart): string => {
  const version = sha256 === null ? "" : ` ${sha256.slice(0, 8)}`;
  if (is_edited === true) return `${id}${version}, as you have changed it by hand`;
  return `${id}${version}${ARMS[arm]}`;
};
const ARMS: Readonly<Record<UsedPart["arm"], string>> = {
  live: "",
  old: " (the old version, while a new one is tried)",
  new: " (a new version that is being tried)",
  kept: " (the version with which the conversation began)",
  trial: " (of a trial)",
};

/** What stands in front of every request, and whose it is. */
export function addsText(adds: readonly Added[]): string {
  const total = adds.reduce((sum, one) => sum + one.tokens, 0);
  const shown = adds.map(
    ({ source, tokens, tools }) =>
      `${source === "core" ? BRAND.name : source.replaceAll(":", " ")} ${tokens.toLocaleString("en-US")}${tools > 0 ? ` (${count(tools, "tool")})` : ""}`,
  );
  return `about ${count(total, "token")} at the beginning of every request: ${shown.join(", ")}`;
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
    story.agents.length > 0
      ? `${count(story.agents.length, "agent")}, each with a contract of its own inside of these limits: inspect names them`
      : `${count(story.turns.length, "turn")}${of(caps.max_turns === undefined ? null : `${caps.max_turns}`)}`,
    `${tokens === null ? "tokens unknown" : count(tokens, "token")}${of(caps.max_tokens === undefined ? null : caps.max_tokens.toLocaleString("en-US"))}`,
    ...(usage === null ? [] : cacheLine(usage)),
    `${duration(time)}${of(caps.max_wall_ms === undefined ? null : duration(caps.max_wall_ms))}`,
    ...(usage === null ? [] : [costText(usage)]),
  ];
}

export function tokensOf(usage: Usage): number | null {
  const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens: out } = usage;
  return fresh === null || out === null ? null : fresh + (cached ?? 0) + out;
}

function cacheLine({ input_uncached_tokens: fresh, input_cached_tokens: cached }: Usage): string[] {
  if (fresh === null || cached === null || fresh + cached === 0) return [];
  const part = Math.round((100 * cached) / (fresh + cached));
  return [`${part}% of what the model read came from the cache of the provider`];
}

function reviewLines({ allowed, refused, by }: Told["story"]["reviews"]): string[] {
  if (allowed + refused === 0) return [];
  return [
    `${by.join(", ")} has answered in your place: ${allowed} yes, ${refused} no${allowed === 0 ? "" : ". See them with review"}`,
  ];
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
    ...(story.limit === null ? [] : [`a request was not sent: ${limitText(story.limit)}`]),
    ...[...failed].map(([what, same]) => `${what} (${count(same.length, "call")})`),
    ...reviewLines(story.reviews),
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

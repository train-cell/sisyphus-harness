/** A run turn by turn, in words. */
import type { ContractTypes } from "@harness/protocol";
import type { MadeFiles } from "@harness/tools";
import { visible } from "@harness/tools/text";
import { openStateText } from "../runs.ts";
import type { Agent, Call, Turn } from "../work/story.ts";
import type { Thought } from "../work/thought.ts";
import type { CameFrom, Told, TurnContext } from "../work/turns.ts";
import { outsideText } from "./external.ts";
import { count, duration, fit, type Look, localTime, table, wrapped } from "./look.ts";
import { receiptText, usageText } from "./receipt.ts";
import { stepLine, stepsHead } from "./steps.ts";

type HookExecution = ContractTypes["HookExecution"];

/** The places in which a person asks. A run of the clock or of the harness itself has a place too, and it says nothing. */
const PLACES: Readonly<Partial<Record<CameFrom["surface"], string>>> = {
  tui: "in the terminal",
  studio: "in the browser",
  mobile: "on a phone",
  whatsapp: "in WhatsApp",
  acp: "in an editor",
};
const ASKERS: Readonly<Record<NonNullable<CameFrom["origin_id"]>, string>> = {
  user: "by you",
  cron_run: "by a scheduled job",
  eval_run: "by a test",
  evolve_trial: "by a trial of a change",
  growth_trial: "by a trial of something new",
  curator_job: "by the care of the memory",
  replay: "by a trial of a lesson",
  test: "by a test",
};

/** `asked for by you, in WhatsApp`: what each turn of the trace says too. */
export function cameText({ origin_id, surface }: CameFrom): string {
  const place = origin_id === "user" || origin_id === null ? PLACES[surface] : undefined;
  const who = origin_id === null ? "asked for" : `asked for ${ASKERS[origin_id]},`;
  return place === undefined ? who.replace(",", "") : `${who} ${place}`;
}

export function storyText(told: Told, look: Look): string {
  const { run, story, forked_from, next_run_id, came_from } = told;
  const head = [
    look.strong(fit(run.contract.goal, look.width)),
    look.quiet(fit(`run ${run.run_id}`, look.width)),
    look.quiet(fit(`session ${run.session_id}`, look.width)),
  ];
  if (came_from !== undefined) head.push(look.quiet(fit(cameText(came_from), look.width)));
  const { took_over } = story;
  if (took_over !== null)
    head.push(
      look.warn(wrapped(`took over from run ${took_over.run_id}: ${took_over.notice}`, look.width)),
    );
  else if (run.parent_run_id !== null && run.parent_run_id !== undefined)
    head.push(look.quiet(fit(`asked for by run ${run.parent_run_id}`, look.width)));
  if (forked_from !== null)
    head.push(
      look.quiet(
        fit(`forked after turn ${forked_from.turn} of ${forked_from.session_id}`, look.width),
      ),
    );
  if (story.setup !== null) {
    const { model, effort, as_helper } = story.setup;
    const thinks = effort === undefined ? "" : ` · effort ${effort}`;
    const by = as_helper === undefined ? "" : ` · the helper ${visible(as_helper)}`;
    head.push(look.quiet(fit(`model ${model}${thinks}${by}`, look.width)));
  }
  if (story.takeovers > 0)
    head.push(look.warn(`taken over by another worker ${count(story.takeovers, "time")}`));
  const parts = [head.join("\n")];
  if (story.steps.length > 0)
    parts.push(
      [
        look.strong(stepsHead(story.steps)),
        ...story.steps.map((one) => `  ${fit(stepLine(one), look.width - 2)}`),
      ].join("\n"),
    );
  if (story.agents.length > 0)
    parts.push(
      [look.strong("Agents"), ...story.agents.map((agent) => agentText(agent, look))].join("\n"),
    );
  else if (story.outside !== null) parts.push(outsideText(story.outside, look));
  else if (story.turns.length > 0)
    parts.push(story.turns.map((turn) => turnText(turn, look)).join("\n"));
  parts.push(
    run.receipt === undefined
      ? openStateText({ ...run, is_lost: told.is_lost === true })
      : receiptText(run.receipt, look, story.near_limits),
  );
  if (told.made !== undefined && told.made.files.length > 0) parts.push(madeText(told.made, look));
  if (next_run_id !== null)
    parts.push(
      look.warn(wrapped(`→ another model went on with the task in run ${next_run_id}`, look.width)),
    );
  return parts.join("\n\n");
}

/** The files stand by name, so that a person finds them in the folder of the project. */
function madeText({ files, more }: MadeFiles, look: Look): string {
  const rows = files.map(({ path, how, bytes }) => {
    const size = bytes === null ? "and not there any more" : count(bytes, "byte");
    return [`  ${visible(path)}`, `${how === "made" ? "new" : "changed"}, ${size}`];
  });
  const rest = more === 0 ? [] : [look.quiet(`  and ${count(more, "more file")}`)];
  return [look.strong("Files that it wrote"), table(rows, look.width), ...rest].join("\n");
}

function agentText({ run_id, what, outcome, why }: Agent, look: Look): string {
  const line = fit(`${what}${why === null ? "" : `: ${why}`}`, look.width - 4);
  const [sign, paint] = SIGNS[outcome];
  return `  ${look[paint](sign)} ${line}\n    ${look.quiet(fit(`run ${run_id}`, look.width - 4))}`;
}

const SIGNS = {
  working: ["·", "quiet"],
  done: ["✓", "good"],
  failed: ["✗", "bad"],
  unknown: ["?", "warn"],
} as const;

export function turnText(turn: Turn, look: Look): string {
  const lines = [`${look.strong(`Turn ${turn.number}`)}  ${look.quiet(localTime(turn.at))}`];
  if (turn.was_shortened) lines.push(look.quiet("  the conversation was shortened before it"));
  if (turn.usage !== null) lines.push(look.quiet(wrapped(usageText(turn.usage), look.width, "  ")));
  for (const reason of turn.retries)
    lines.push(look.warn(fit(`  asked again: ${reason.replaceAll("_", " ")}`, look.width)));
  if (turn.refused !== null)
    lines.push(look.warn(fit(`  the answer was refused: ${turn.refused}`, look.width)));
  lines.push(...turn.calls.map((call) => callText(call, look)));
  return lines.join("\n");
}

function callText(call: Call, look: Look): string {
  const time = call.ms === null ? "" : ` (${duration(call.ms)})`;
  const words = `${visible(call.summary) || call.tool}${time}`;
  if (call.ok === null)
    return look.warn(fit(`  ? ${words}: nobody knows how it ended`, look.width));
  if (call.ok) return fit(`  ✓ ${words}`, look.width);
  return look.bad(fit(`  ✗ ${words}: ${call.code ?? "failed"}`, look.width));
}

const MOST_THOUGHT = 40;

/** The thinking is no answer and no promise, so its head says whose words they are. */
export function thoughtText({ text, closed }: Thought, look: Look): string {
  const head = look.strong("What the model thought");
  if (text === "") return `${head}\n  Its provider keeps it to itself.`;
  const lines = wrapped(visible(text), look.width, "  ").split("\n");
  const left = lines.length - MOST_THOUGHT;
  const more = `  [${count(left, "more line")}: --json has them]`;
  return [
    `${head}, as its provider tells it`,
    ...lines.slice(0, MOST_THOUGHT),
    ...(left > 0 ? [look.quiet(more)] : []),
    ...(closed > 0
      ? [look.quiet(`  Its provider keeps ${count(closed, "piece")} to itself.`)]
      : []),
  ].join("\n");
}

/** The parts of a context, in the order in which the model gets them. */
export const PARTS: readonly (readonly [name: string, words: string])[] = [
  ["system", "prompt and tools"],
  ["procedural", "rules"],
  ["working", "working notes"],
  ["skills", "skills"],
  ["history", "conversation"],
  ["output_reserve", "kept free for the answer"],
];

/** The numbers of a provider are smaller: these decide whether a request still fits, so they may not be too low. */
const COUNTED = "Counted by the harness, and rather too high than too low.";

export function contextText(context: TurnContext | null, look: Look): string {
  if (context === null) return look.quiet("What the model had before this turn was not kept.");
  const tokens = context.tokens as Readonly<Record<string, number>>;
  const rows = PARTS.filter(([name]) => (tokens[name] ?? 0) > 0).map(([name, words]) => [
    words,
    count(tokens[name] ?? 0, "token"),
  ]);
  const place =
    context.commit === null
      ? "no git"
      : `${context.branch ?? "no branch"} at ${context.commit.slice(0, 12)}, ${count(context.changed_files, "changed file")}`;
  const hooks = context.hooks as unknown as readonly HookExecution[];
  return [
    look.strong("What the model had"),
    look.quiet(wrapped(COUNTED, look.width)),
    table(rows, look.width),
    look.quiet(fit(`${count(context.messages, "message")} · ${place}`, look.width)),
    ...(hooks.length === 0 ? [] : [look.strong("Hooks that ran before it")]),
    ...hooks.map((hook) => hookText(hook, look)),
  ].join("\n");
}

function hookText({ hook_id, event, status, decision, duration_ms }: HookExecution, look: Look) {
  const said = decision === undefined ? status : `${decision.action}, ${visible(decision.reason)}`;
  const line = fit(`  ${hook_id} at ${event}: ${said} (${duration(duration_ms)})`, look.width);
  return status === "ok" ? line : look.warn(line);
}

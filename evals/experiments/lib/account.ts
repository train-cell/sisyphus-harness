/**
 * What an attempt has cost and done, for the report (plan §11.4, §11.6). The tokens come from the played provider and everything else from the
 * record of the program. The time that the experiment itself needs is a number of its own, so nobody takes it for the time of the program.
 */
import { storyOf } from "../../../packages/cli/src/work/story.ts";
import type {
  ContractTypes,
  KernelClient,
  UsedInRun,
} from "../../../packages/protocol/src/index.ts";
import type { PlayedCall } from "./model-server.ts";
import type { Said } from "./product.ts";

export const ACCOUNT = "account/1";

export interface ModelAccount {
  readonly requests: number;
  /** Requests that got no answer. */
  readonly unanswered: number;
  readonly fresh_tokens: number;
  readonly cached_tokens: number;
  readonly output_tokens: number;
}

export interface ToolAccount {
  readonly tool: string;
  /** Another tool has called it, for example the search of tools. */
  readonly is_inside: boolean;
  readonly ok: boolean | null;
  readonly code: string | null;
}

export interface Account {
  readonly format: typeof ACCOUNT;
  readonly experiment: string;
  readonly arm: string;
  readonly task: string;
  /** Null when the program ended without a receipt. */
  readonly state: string | null;
  /** Why it did not succeed, in the word of the receipt. */
  readonly reason: string | null;
  readonly exit: number | null;
  readonly program_ms: number;
  /** The time of the experiment around the program: homes, servers, settings, and the end of all of them. */
  readonly begin_ms: number;
  readonly end_ms: number;
  readonly models: Readonly<Record<string, ModelAccount>>;
  /** How long each request stood in the line of the model. */
  readonly waits_ms: readonly number[];
  readonly answers_ms: readonly number[];
  /** The tools whose definitions came with the first request. */
  readonly offered: readonly string[];
  /** Answers of a model. */
  readonly turns: number;
  /** Requests that were sent again. */
  readonly repeated: number;
  /** Rounds in which a failed check went back to the model. */
  readonly repairs: number;
  /** Runs below the first one. */
  readonly helpers: number;
  readonly tools: readonly ToolAccount[];
  readonly checks: { readonly passed: number; readonly failed: number; readonly missing: number };
  readonly route: { readonly selected: string; readonly basis: string } | null;
  readonly way: string | null;
  /** The flags that have changed something, with the model of the first run. Null when a run did not say it. */
  readonly used: UsedFlags | null;
  /** Requests for which the recording had nothing. With one of them the attempt says nothing about the program. */
  readonly unrecorded: number;
  readonly more: Readonly<Record<string, number | string | null>>;
}

/** What the program itself has recorded at the end of its runs. A helper with another model is not in it. */
export type UsedFlags = Pick<UsedInRun, "model_id" | "flags">;

type Run = ContractTypes["ResultReceipt"];

export interface AccountParts {
  readonly experiment: string;
  readonly arm: string;
  readonly task: string;
  readonly said: Pick<Said, "exit" | "ms">;
  readonly calls: readonly PlayedCall[];
  readonly beginMs: number;
  /** Runs that the home had before this attempt. They belong to the earlier work. */
  readonly earlier: ReadonlySet<string>;
}

/** Every run that the home knows, the newest first. */
export async function runsOf(system: Pick<KernelClient, "call">): Promise<readonly string[]> {
  return (await system.call("run.list", { limit: 500 })).runs.map(({ run_id }) => run_id);
}

/** `end_ms` is known only when everything has ended, so the arm adds it. */
export async function accountOf(
  system: Pick<KernelClient, "call">,
  { experiment, arm, task, said, calls, beginMs, earlier }: AccountParts,
): Promise<Account> {
  const runs = (await runsOf(system)).filter((run) => !earlier.has(run));
  const [first, ...later] = runs.toReversed();
  const stories = await Promise.all(runs.map((run) => storyOf(system, run)));
  const turns = stories.flatMap((story) => story.turns);
  const events = await Promise.all(runs.map((run) => eventsOf(system, run)));
  const receipt: Run | null =
    first === undefined ? null : (await system.call("run.receipt", { run_id: first })).receipt;
  const routes =
    first === undefined ? [] : (await system.call("route.list", { run_id: first })).items;
  const route = routes.at(-1)?.decision;
  const outcomes = receipt?.checks.map(({ outcome }) => outcome) ?? [];
  const passed = outcomes.filter((one) => one === "passed").length;
  const failed = outcomes.filter((one) => one === "failed").length;
  const main = first === undefined ? undefined : stories.at(-1);
  return {
    ...{ format: ACCOUNT, experiment, arm, task },
    state: receipt?.terminal_state ?? null,
    reason: receipt?.state_reason ?? null,
    exit: said.exit,
    program_ms: said.ms,
    begin_ms: beginMs,
    end_ms: 0,
    models: modelsOf(calls),
    waits_ms: calls.map(({ waited_ms }) => waited_ms),
    answers_ms: calls.map(({ answer_ms }) => answer_ms),
    offered: calls[0]?.offered ?? [],
    turns: calls.filter(({ usage }) => usage !== null).length,
    repeated: turns.reduce((sum, turn) => sum + turn.retries.length, 0),
    repairs: stories.reduce((sum, story) => sum + story.repairs, 0),
    helpers: later.length,
    tools: [
      ...turns
        .flatMap((turn) => turn.calls)
        .map(({ tool, ok, code }) => ({ tool, is_inside: false, ok, code })),
      ...events.flatMap(({ inside }) => inside),
    ],
    checks: { passed, failed, missing: outcomes.length - passed - failed },
    route: route === undefined ? null : { selected: route.selected, basis: basisOf(route) },
    way: main?.way?.way ?? null,
    used: together(events.map(({ used }) => used).toReversed()),
    unrecorded: calls.filter(({ is_recorded }) => !is_recorded).length,
    more: {},
  };
}

const basisOf = (route: ContractTypes["RouteDecision"]): string => route.reason;

export function modelsOf(calls: readonly PlayedCall[]): Readonly<Record<string, ModelAccount>> {
  const byModel = Object.entries(Object.groupBy(calls, ({ model }) => model));
  return Object.fromEntries(
    byModel.map(([model, mine = []]): [string, ModelAccount] => {
      const usages = mine.flatMap(({ usage }) => (usage === null ? [] : [usage]));
      const cached = sum(usages.map((usage) => usage.prompt_tokens_details.cached_tokens));
      return [
        model,
        {
          requests: mine.length,
          unanswered: mine.length - usages.length,
          fresh_tokens: sum(usages.map((usage) => usage.prompt_tokens)) - cached,
          cached_tokens: cached,
          output_tokens: sum(usages.map((usage) => usage.completion_tokens)),
        },
      ];
    }),
  );
}

const sum = (values: readonly number[]): number => values.reduce((all, one) => all + one, 0);

const PAGE = 500;

/** The first run says for which model this is. One that was stopped did not say what it used, and then nobody knows it of the attempt. */
export function together(runs: readonly (UsedInRun | null)[]): UsedFlags | null {
  const told = runs.filter((one) => one !== null);
  const [first] = told;
  if (first === undefined || told.length < runs.length) return null;
  const times = new Map<string, number>();
  for (const one of told)
    if (one.model_id === first.model_id)
      for (const flag of one.flags)
        times.set(flag.flag_id, (times.get(flag.flag_id) ?? 0) + flag.times);
  const flags = [...times].map(([flag_id, times]) => ({ flag_id, times }));
  return { model_id: first.model_id, flags };
}

interface Told {
  readonly inside: readonly ToolAccount[];
  readonly used: UsedInRun | null;
}

/** What the story of a run does not tell: the calls that a tool has made, one by one, and what the run used. */
async function eventsOf(system: Pick<KernelClient, "call">, run_id: string): Promise<Told> {
  const inside: ToolAccount[] = [];
  let used: UsedInRun | null = null;
  for (let after_seq = 0; ; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: PAGE });
    for (const { payload } of page.events) {
      const { phase, tool, ok, code } = payload as { readonly [name: string]: unknown };
      if (phase === "used") used = (payload as { readonly used: UsedInRun }).used;
      if (phase === "inside_result")
        inside.push({
          tool: String(tool),
          is_inside: true,
          ok: ok === true,
          code: typeof code === "string" ? code : null,
        });
    }
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return { inside, used };
  }
}

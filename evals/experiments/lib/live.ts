/**
 * An experiment with a model of the person in the place of a played one. Everything else is the same: the same tasks, arms and programs, the
 * same way of a request through the kernel. The runner has laid a folder down for that (`look.ts`): the models of the person, each with the
 * played model in whose place it works, what the person allows, and the limits that every attempt gets.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Setup, storyOf } from "../../../packages/cli/src/work/story.ts";
import {
  type ContractTypes,
  type KernelClient,
  parseStrict,
} from "../../../packages/protocol/src/index.ts";
import type { Account } from "./account.ts";
import type { Home } from "./home.ts";
import { nameOf } from "./models.ts";
import { type ExperimentSettings, invalid, members, texts } from "./settings.ts";

export const FORMAT = "live/1";
/** What lies in the folder. The first two are the files of a home, and the last one says the rest. */
export const FILES = { models: "models.json", limits: "limits.json", live: "live.json" } as const;

export interface Live {
  readonly folder: string;
  /** `PROVIDER/MODEL` by the name of the played model in whose place it works. */
  readonly models: ReadonlyMap<string, string>;
  /** The limits of an attempt, and where its words may go, for the command `run`. */
  readonly words: readonly string[];
  /** So long the program may work before the Arena ends everything of the attempt, its kernel too. */
  readonly workMs: number;
}

/** So much earlier the program is told to end. Then its kernel still says what the attempt has used, also when it was too slow. */
const REST_MS = 20_000;
const restOf = (ms: number): number => Math.min(REST_MS, ms / 10);

export function readLive(folder: string): Live {
  const file = members(parseStrict(readFileSync(join(folder, FILES.live), "utf8")), FILES.live);
  const { format, models, words, seconds } = file;
  if (format !== FORMAT || typeof seconds !== "number")
    throw invalid(`${FILES.live} is not ${FORMAT}`);
  const wholeMs = seconds * 1000;
  const names = Object.entries(members(models, "models"));
  return {
    ...{ folder, words: texts(words, "words"), workMs: wholeMs - restOf(wholeMs) },
    models: new Map(names.map(([played, name]) => [played, String(name)])),
  };
}

/** The files of the person, into the home of an attempt. */
export function layIn({ folder }: Live, home: Pick<Home, "path">): void {
  const config = join(home.path, "config");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  for (const name of [FILES.models, FILES.limits])
    if (existsSync(join(folder, name))) copyFileSync(join(folder, name), join(config, name));
}

/** The settings of an arm name a played model where they mean the one that works in its place. */
export function namedLive(settings: ExperimentSettings, live: Live): ExperimentSettings {
  const names = new Map([...live.models].map(([played, name]) => [nameOf(played), name]));
  const options = settings.arm.options.map((word) => names.get(word) ?? word);
  return { ...settings, arm: { ...settings.arm, options } };
}

/** What a model of the person has used in an attempt. Null is a number that its provider did not say. */
export interface LiveAccount {
  readonly requests: number;
  readonly unanswered: number;
  readonly fresh_tokens: number | null;
  readonly cached_tokens: number | null;
  readonly output_tokens: number | null;
}

export interface AskedLive extends Pick<Account, "turns" | "offered"> {
  readonly models: Readonly<Record<string, LiveAccount>>;
  /** What the answers have cost by the prices of the person. Null when one of them has none that anybody knows. */
  readonly usd: number | null;
}

type Usage = ContractTypes["Usage"];

const plus = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a + b;
/** A model of this computer without a price costs nothing. Of one that has a price nobody knows it when the server did not count. */
const costOf = ({ cost_usd }: Usage, setup: Setup | null): number | null =>
  setup?.is_local === true && setup.has_price === false ? 0 : cost_usd;

/**
 * What the record of the runs says about the answers, in place of what a played server has counted. How long a request stood in the line of a
 * server, no server of a person tells. The runs come as the kernel lists them, the newest first.
 */
export async function askedLive(
  system: Pick<KernelClient, "call">,
  runs: readonly string[],
  live: Live,
): Promise<{
  readonly account: AskedLive;
  readonly answers: readonly { readonly usage: object }[];
}> {
  const stories = await Promise.all(runs.toReversed().map((run) => storyOf(system, run)));
  const played = new Map([...live.models].map(([name, model]) => [model, name]));
  const models: Record<string, LiveAccount> = {};
  const answers: { readonly usage: object }[] = [];
  let usd: number | null = 0;
  for (const { setup, turns } of stories) {
    const model = played.get(setup?.model ?? "") ?? setup?.model ?? "unknown";
    for (const { usage, retries } of turns) {
      const before = models[model] ?? NOTHING;
      const answered = usage === null ? 0 : 1;
      if (usage !== null) answers.push({ usage: asSent(usage) });
      usd = plus(usd, usage === null ? 0 : costOf(usage, setup));
      models[model] = {
        requests: before.requests + answered + retries.length,
        unanswered: before.unanswered + retries.length,
        fresh_tokens: plus(before.fresh_tokens, usage === null ? 0 : usage.input_uncached_tokens),
        cached_tokens: plus(before.cached_tokens, usage === null ? 0 : usage.input_cached_tokens),
        output_tokens: plus(before.output_tokens, usage === null ? 0 : usage.output_tokens),
      };
    }
  }
  const offered = stories[0]?.setup?.tools ?? [];
  return { account: { models, usd, turns: answers.length, offered }, answers };
}

const NOTHING: LiveAccount = {
  ...{ requests: 0, unanswered: 0 },
  ...{ fresh_tokens: 0, cached_tokens: 0, output_tokens: 0 },
};

/** In the dialect that the Arena reads of every arm. What nobody knows is left out, and stays unknown there. */
function asSent({
  input_uncached_tokens: fresh,
  input_cached_tokens: cached,
  output_tokens,
}: Usage): object {
  if (fresh === null || cached === null || output_tokens === null) return {};
  return {
    prompt_tokens: fresh + cached,
    completion_tokens: output_tokens,
    prompt_tokens_details: { cached_tokens: cached },
  };
}

/** What counts against the budget of the person. */
export interface Used {
  readonly tokens: number;
  readonly usd: number;
}

/**
 * All that the kernel of this home has counted for its models, also for a request of which nobody knows the end: such a one counts with the
 * most that it can have used and cost, as in every other run.
 */
export async function usedIn(system: Pick<KernelClient, "call">, live: Live): Promise<Used> {
  const [name = ""] = live.models.values();
  const { month } = await system.call("guards.owner_budget", {
    ...{ provider_id: name.slice(0, name.indexOf("/")), tokens_high: 0, cost_usd_high: 0 },
  });
  return {
    tokens: month.reserved_tokens + month.uncertain_tokens + month.settled_tokens,
    usd: month.cost_known_usd,
  };
}

/** What came to it since then. The home may have earlier work in it, which was counted when it was done. */
export const since = (before: Used, now: Used): Used => ({
  tokens: now.tokens - before.tokens,
  usd: now.usd - before.usd,
});

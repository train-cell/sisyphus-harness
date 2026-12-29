/**
 * Who does a task (plan §8.2, H8). It is decided once, before the run, from the list of the owner in `config/models.json`, from what was
 * measured, and from what finished tasks have shown. Without a list it is the model that the person has chosen. The decision goes into the
 * record with its reason, and `explain` reads it from there.
 */
import { createHash } from "node:crypto";
import { cpus, totalmem } from "node:os";
import { type GitRunner, gitIn } from "@harness/context";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import {
  chooseRoute,
  decisionOf,
  type Errand,
  estimateOf,
  isTaskClass,
  kindOf,
  languageOf,
  type NoRoute,
  type OutcomeRow,
  type Preference,
  type ProjectSize,
  type Refused,
  type Route,
  type RouteChoice,
  type RouterInput,
  type RouterRules,
  riskOf,
  routeIdOf,
  shadowOf,
  TASK_CLASSES,
} from "@harness/router";
import { DEFAULT_SETTINGS, estimateTokens } from "@harness/runtime";
import { BudgetGone, NotAvailable, UsageError } from "../errors.ts";
import { whyAway } from "../models/ask-port.ts";
import { isLoopback, MODELS_FILE, type ModelsFile } from "../models/settings.ts";
import type { Caps } from "./budget.ts";
import { projectTypeOf } from "./checks.ts";
import { longestAnswerOf, runProfile } from "./profile.ts";
import { chooseModel, type KnownModel, meet } from "./provider.ts";
import { withoutMark } from "./reply.ts";
import { readRules } from "./rules-file.ts";

/** A change of the words with which every run begins makes the old counts of outcomes worthless. */
export const PROMPT_VERSION = "coding-1";

type System = Pick<KernelClient, "call">;

export interface RouteWish {
  readonly system: System;
  readonly appHome: string;
  readonly file: ModelsFile;
  /** The project, where the run works. */
  readonly root: string;
  readonly goal: string;
  /** False for a plan. */
  readonly changes: boolean;
  /** Paths that the person has named. */
  readonly places: readonly string[];
  readonly caps: Caps;
  readonly preference: Preference;
  readonly kind?: string;
  /** `provider/model`, when the person has named one. */
  readonly named?: string;
  /** The model of the conversation that goes on, and the tokens that it holds. */
  readonly before?: { readonly model: string | null; readonly tokens: number };
  readonly localOnly: boolean;
  /** Finished tasks and exams say nothing for a run with `--all-off`, and it says nothing about the program with its switches. */
  readonly allOff?: true | undefined;
  /** Bytes of the words that go along with the goal. */
  readonly wordBytes: number;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

/** Everything that a run and a later change of its model need. It goes to another process as JSON. */
export interface Routed {
  readonly choice: RouteChoice;
  readonly rules: RouterRules;
  readonly shadow: string | null;
  /** By route, what stands behind the counts of its outcomes. */
  readonly policies: Readonly<Record<string, string>>;
}

export interface Chosen extends Routed {
  readonly model: KnownModel;
  readonly privacy: ContractTypes["PrivacyRule"];
}

export async function chooseForRun(wish: RouteWish): Promise<Chosen> {
  const { file, named, before, system } = wish;
  const usual = before?.model ?? file.default;
  const { names: wanted, isList } = namesFor(wish, usual);
  const hasChoice = wanted.length > 1;
  // What the owner has said about the list holds also for a list with one model.
  const localOnly = wish.localOnly || (isList && file.routing?.local_only === true);
  const models = await Promise.all(
    wanted.map((name) => meet(chooseModel(file, name), wish.signal)),
  );
  // The person can have named a model by its second name. From here on it has only its own.
  const names = models.map(({ name }) => name);
  const privacy = {
    local_only: localOnly || models.every((model) => model.isLocal),
    allowed_providers: [...new Set(models.map(({ provider }) => provider.id))],
  };
  const errand = await errandFor(wish, names, privacy);
  const known = await Promise.all(
    models.map((model) => factsOf(model, errand, { ...wish, hasChoice })),
  );
  const { rules, trial, problem } = await readRules(wish.appHome);
  if (problem !== null) wish.note(problem);
  const policies = Object.fromEntries(known.map(({ route, policy }) => [route.routeId, policy]));
  const input: RouterInput = {
    routes: known.map(({ route }) => route),
    usual: usual === null ? "" : idOf(usual),
    goesOn: before !== undefined && named === undefined,
    rules,
    // With one model there is nothing to compare.
    outcomes: hasChoice && wish.allOff !== true ? await outcomesOf(system) : [],
    policyOf: ({ routeId }) => policies[routeId] ?? "",
  };
  const choice = chooseRoute(errand, input);
  if (choice.selected === null) throw nobody(choice);
  const { routeId } = choice.selected.route;
  const model = models.find(({ name }) => idOf(name) === routeId);
  if (model === undefined) throw new TypeError("the chosen model is not one of the models");
  const shadow = trial === null ? null : shadowIn(errand, input, choice, trial);
  return { choice, rules, shadow, policies, model, privacy };
}

export const bytesOf = (files: readonly { readonly text: string }[]): number =>
  files.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0);

/** The part of a choice that another process needs. */
export const routedOf = ({ choice, rules, shadow, policies }: Routed): Routed => ({
  ...{ choice, rules, shadow, policies },
});

/** Outcomes of tasks that several agents did say nothing about one agent, so they are counted apart. */
export const inWay = (chosen: Chosen, way: string): Chosen =>
  way === "single"
    ? chosen
    : {
        ...chosen,
        policies: Object.fromEntries(
          Object.entries(chosen.policies).map(([route, policy]) => [route, digest([policy, way])]),
        ),
      };

/** The decision for the record of a run. `step` counts the decisions of one run. */
export const recordOfChoice = (
  { choice, policies, shadow }: Routed,
  runId: string,
  step: number,
  fallback?: string,
): ContractTypes["RouteDecision"] =>
  decisionOf(choice, {
    ...{ runId, step, policy: policies[choice.selected.route.routeId] ?? "" },
    ...(shadow === null ? {} : { shadow }),
    ...(fallback === undefined ? {} : { fallback }),
  });

/** `provider/model`, or null in a run of an older program, which wrote no decision. */
export function modelIn(decision: ContractTypes["RouteDecision"] | undefined): string | null {
  const one = decision?.eligible.find(({ route_id }) => route_id === decision.selected);
  return one === undefined ? null : `${one.provider_id}/${one.model_id}`;
}

/** The model that worked in a run last, by its record. */
export async function modelOfRun(system: KernelClient, run_id: string): Promise<string | null> {
  const { items } = await system.call("route.list", { run_id, limit: 1 });
  return modelIn(items[0]?.decision);
}

/** What the person reads before the run begins: who does it and why, and what it may use at most, when that is not said beside it. */
export function announced({ choice, model }: Chosen, limits: Caps | null): string {
  const caps = limits ?? {};
  const first = firstCost(choice.selected.option.estimate, model.info, caps);
  const most = [
    ...(caps.max_tokens === undefined ? [] : [`${caps.max_tokens.toLocaleString("en-US")} tokens`]),
    ...(caps.max_turns === undefined ? [] : [`${caps.max_turns} turns`]),
    ...(caps.max_wall_ms === undefined ? [] : [`${Math.round(caps.max_wall_ms / 60_000)} minutes`]),
    ...(model.info.price === null || caps.max_cost_usd === undefined
      ? []
      : [`$${caps.max_cost_usd.toFixed(2)}`]),
  ];
  const cost =
    first === null || first === 0 ? "" : ` The first request can cost $${first.toFixed(4)}.`;
  return `${choice.reason}.${most.length === 0 ? "" : ` At most ${most.join(", ")}.`}${cost}`;
}

/**
 * What the first request can cost at most. The choice counts an answer of the usual length. A model that takes an effort may write a longer
 * one, as far as the money of the run goes: a request is made shorter before it costs more than that.
 */
function firstCost(
  estimate: ContractTypes["UsageEstimate"] | undefined,
  info: KnownModel["info"],
  { max_cost_usd = Number.POSITIVE_INFINITY }: Caps,
): number | null {
  const usual = estimate?.cost_usd_high ?? null;
  if (usual === null || info.price === null) return usual;
  const longer = Math.max(0, longestAnswerOf(info) - (estimate?.output_tokens_high ?? 0));
  return Math.min(max_cost_usd, usual + (longer * info.price.outputPerMtok) / 1_000_000);
}

interface Names {
  readonly names: readonly string[];
  /** They are the list of the owner, and not a model that somebody has named or a conversation has begun with. */
  readonly isList: boolean;
}

function namesFor({ file, named, before }: RouteWish, usual: string | null): Names {
  const one = (name: string): Names => ({ names: [name], isList: false });
  if (named !== undefined) return one(named);
  const names = file.routing?.models ?? [];
  if (usual === null || names.length === 0 || (before !== undefined && !names.includes(usual)))
    return one(usual ?? "");
  return { names, isList: true };
}

const idOf = (name: string): string => {
  const slash = name.indexOf("/");
  return routeIdOf(name.slice(0, slash), name.slice(slash + 1));
};

/** The system prompt and the tools have at most 2,500 tokens and the list of skills 1,500 (plan §7.2), and messages have a frame. */
const FIRST_LOW = 1_500;
const FIRST_HIGH = 5_000;

async function errandFor(
  wish: RouteWish,
  names: readonly string[],
  privacy: ContractTypes["PrivacyRule"],
): Promise<Errand> {
  const { changes, kind, places, caps, preference, before, named, root } = wish;
  const goal = withoutMark(wish.goal);
  if (kind !== undefined && !isTaskClass(kind))
    throw new UsageError(`--kind is ${TASK_CLASSES.join(", ")}, not "${kind}"`);
  const words = Buffer.byteLength(wish.goal) + wish.wordBytes;
  const held = before?.tokens ?? 0;
  const [only] = names;
  // The default model without a list is one that the person has chosen, as one that was named.
  const isBound = named !== undefined || (names.length === 1 && before === undefined);
  return {
    taskClass: kind ?? kindOf(goal, changes),
    language: languageOf(goal),
    projectType: await projectTypeOf(root),
    projectSize: await sizeOf(gitIn(root)),
    risk: riskOf(goal, places),
    needs: ["tools"],
    inputTokens: {
      low: FIRST_LOW + Math.ceil(words / 6) + held,
      high: FIRST_HIGH + estimateTokens(words) + held,
      held,
    },
    outputTokensHigh: DEFAULT_SETTINGS.maxOutputTokens,
    privacy: { localOnly: privacy.local_only, allowedProviders: privacy.allowed_providers },
    named: isBound && only !== undefined ? { routeId: idOf(only) } : {},
    msLeft: caps.max_wall_ms ?? null,
    tokensLeft: caps.max_tokens ?? null,
    usdLeft: caps.max_cost_usd ?? null,
    preference,
  };
}

const MEDIUM = 200;
const LARGE = 2_000;

/** By the files that the repository has. What is ignored is not its work. */
async function sizeOf(git: GitRunner): Promise<ProjectSize> {
  let list: string;
  try {
    list = await git(["ls-files", "-z"]);
  } catch {
    // intentionally ignored: without a repository nobody has counted the files, and the size is not known
    return "none";
  }
  const files = list.split("\0").length - 1;
  if (files === 0) return "none";
  if (files < MEDIUM) return "small";
  return files < LARGE ? "medium" : "large";
}

interface Facts {
  readonly route: Route;
  readonly policy: string;
}

async function factsOf(
  model: KnownModel,
  errand: Errand,
  { system, appHome, root, hasChoice, allOff, signal }: RouteWish & { readonly hasChoice: boolean },
): Promise<Facts> {
  const { provider, info, facts, isLocal } = model;
  const base: Route = {
    routeId: routeIdOf(provider.id, info.id),
    providerId: provider.id,
    modelId: info.id,
    revision: facts.version,
    isLocal,
    contextWindow: info.contextWindow,
    maxOutputTokens: info.maxOutputTokens,
    price: info.price,
    abilities: {},
    closed: null,
    ownerLimit: null,
    queue: 0,
    speed: null,
  };
  const { input_tokens_high, output_tokens_high, cost_usd_high } = estimateOf(base, errand);
  const allowed = await system.call("guards.owner_budget", {
    provider_id: provider.id,
    tokens_high: input_tokens_high + output_tokens_high,
    cost_usd_high,
  });
  const profile = await runProfile({ system, appHome, root, facts, allOff, note: () => undefined });
  const way = [PROMPT_VERSION, profile.settings, isLocal ? COMPUTER : null];
  const policy = digest(allOff === true ? [...way, "all_off"] : way);
  const ownerLimit = allowed.refusal?.message ?? null;
  if (!hasChoice) return { route: { ...base, ownerLimit }, policy };
  const [measured, queue] = await Promise.all([
    allOff === true ? NOT_MEASURED : measuredOf(system, model),
    queueOf(system, base),
  ]);
  const closed = await whyClosed(model, signal);
  // The careful guess at its window is no reason against a model that cannot say its window now. With one, a long task would leave this
  // computer only because the server is away.
  const isGuess = closed !== null && isLocal && !hasWindow(model);
  const contextWindow = isGuess ? Number.MAX_SAFE_INTEGER : base.contextWindow;
  return { route: { ...base, ...measured, contextWindow, queue, ownerLimit, closed }, policy };
}

/** Its owner or its server has said how much it reads at once. */
const hasWindow = ({ provider, info, facts }: KnownModel): boolean =>
  facts.context_window !== null ||
  provider.models.some(({ id, context_window }) => id === info.id && context_window !== null);

/** The same model works in another way on another computer. */
const COMPUTER = `${cpus()[0]?.model ?? "unknown"} ${cpus().length} ${totalmem()}`;

const digest = (parts: unknown): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

type Measured = Pick<Route, "abilities" | "speed">;
const NOT_MEASURED: Measured = { abilities: {}, speed: null };

/** What the exam of the model has shown (plan Appendix J2), as long as it was this model. */
async function measuredOf(
  system: System,
  { provider, info, facts }: KnownModel,
): Promise<Measured> {
  const { newest, reason } = await system.call("ability.level", {
    provider_id: provider.id,
    model_id: info.id,
    version: facts.version,
    quantization: facts.quantization,
  });
  if (newest === null || reason === "another_version" || reason === "damaged") return NOT_MEASURED;
  const { results, speed } = newest.receipt;
  const can = (family: string): boolean | undefined => {
    const result = results.find(({ task_family }) => task_family === family);
    // Half of the exercises is far less than any level asks for, and more than luck.
    return result === undefined ? undefined : result.passed * 2 > result.attempts;
  };
  const abilities = {
    tools: can("tool_calls"),
    tools_at_once: can("parallel_tools"),
    structured_output: can("structured_output"),
  };
  const known = Object.fromEntries(
    Object.entries(abilities).filter(([, value]) => value !== undefined),
  );
  const { ttft_ms, tokens_per_second } = speed;
  return {
    abilities: known,
    speed:
      ttft_ms === null || tokens_per_second === null
        ? null
        : { firstTokenMs: ttft_ms, tokensPerSecond: tokens_per_second },
  };
}

const NEWEST = 100;
const AT_WORK = new Set(["accepted", "running", "verifying"]);

/** Tasks that this model works on now. */
async function queueOf(system: System, route: Route): Promise<number> {
  const { items } = await system.call("route.list", { limit: NEWEST });
  return items.filter(({ decision, state }) => {
    if (!AT_WORK.has(state)) return false;
    const mine = decision.eligible.find(({ route_id }) => route_id === decision.selected);
    return mine?.provider_id === route.providerId && mine.model_id === route.modelId;
  }).length;
}

async function whyClosed(
  { provider, info }: KnownModel,
  signal: AbortSignal,
): Promise<string | null> {
  if (isLoopback(new URL(provider.base_url))) return whyAway(provider.base_url, info.id, signal);
  // A server far away is not asked before there is work for it.
  return info.price === null ? `nobody has written its price into ${MODELS_FILE}` : null;
}

async function outcomesOf(system: System): Promise<readonly OutcomeRow[]> {
  return (await system.call("route.outcomes", {})).outcomes;
}

/** The rules on trial only look on. When they fail, the task goes on without them. */
function shadowIn(
  errand: Errand,
  input: RouterInput,
  choice: RouteChoice,
  trial: RouterRules,
): string | null {
  const { routeId } = shadowOf(errand, input, choice, trial);
  return choice.eligible.some(({ route }) => route.routeId === routeId) ? routeId : null;
}

const MONEY = new Set(["owner_limit", "no_money_left", "no_tokens_left"]);

function nobody({ reason, refused }: NoRoute): Error {
  const isMoney = ({ refusals }: Refused) => refusals.some(({ code }) => MONEY.has(code));
  if (refused.some(isMoney))
    return new BudgetGone(`${reason}. What you allow stands in config/limits.json`);
  return new NotAvailable(`${reason}. Nothing was sent`);
}

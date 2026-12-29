/**
 * When another model takes a task over (plan §8.2): the provider does not answer, or the model has failed three times in the same way. The
 * next run stands below the first one, so both together keep its limits, and it may do nothing that the first one could not.
 */
import { gitIn, readGit } from "@harness/context";
import type { ContractTypes, KernelClient, RouteRecord } from "@harness/protocol";
import {
  type Detour,
  escalationFrom,
  fallbackFrom,
  nameOf,
  type RouteChoice,
  relayText,
} from "@harness/router";
import {
  failureIn,
  type History,
  MAX_IDENTICAL_FAILURES,
  SessionTrees,
  type TaskContract,
} from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { WRITE_TAKEN, whenGone } from "./again.ts";
import { giveUp, type Job, newRunId, submit } from "./begin.ts";
import { type Routed, recordOfChoice } from "./route.ts";
import { type Story, storyOf } from "./story.ts";

type Receipt = ContractTypes["ResultReceipt"];
type System = Pick<KernelClient, "call">;

export interface Takeover {
  readonly job: Job;
  readonly notice: string;
  readonly waitMs: number;
}

/**
 * What goes on after a run that has ended, or null. `why` says to a person that something could have gone on and does not. The last command
 * of the first run can have a moment left, and nobody else writes there before it has ended.
 */
export async function takeoverAfter(
  system: System,
  { route, ...job }: Job,
  receipt: Receipt,
  signal: AbortSignal,
): Promise<Takeover | { readonly why: string } | null> {
  if (route === undefined || receipt.terminal_state !== "failed") return null;
  const { routed, tried } = route;
  const detour = detourFor(receipt, routed, tried);
  if (detour === null) return null;
  if (detour.to === null) return { why: detour.why };
  const { run } = job.grant;
  const story = await storyOf(system, run.run_id);
  const { items } = await system.call("route.list", { run_id: run.run_id, limit: 1 });
  const caps = left(run.contract.caps, receipt, story, items[0]?.charged ?? knownIn(receipt));
  if (caps === null) return { why: "nothing of the limits of this task is left" };
  const { kind, to, notice, waitMs } = detour;
  const isFallback = kind === "fallback";
  const end = await lastOf(system, run);
  // After an outage the next model reads what was done. After failures it hears only what went wrong, because the long way led nowhere.
  const goal = isFallback ? run.contract.goal : await relayOf(system, run.contract, story, end);
  const run_id = newRunId();
  const contract: TaskContract = { ...run.contract, run_id, goal, caps };
  const choice: RouteChoice = { ...routed.choice, selected: to, reason: notice };
  const decision = recordOfChoice({ ...routed, choice }, run_id, 0, detour.kind);
  let grant: Job["grant"];
  try {
    const ask = () => submit(system, contract, decision, run.run_id);
    grant = await whenGone(WRITE_TAKEN, ask, signal);
  } catch (error) {
    if (signal.aborted) return null;
    if (codeOf(error) !== WRITE_TAKEN) throw error;
    return { why: "a command of this run is still at work in the same place" };
  }
  // Somebody has stopped the task while the kernel began this run, so nobody goes on with it.
  if (signal.aborted) {
    await giveUp(system, run_id);
    return null;
  }
  return {
    notice,
    waitMs,
    job: {
      ...job,
      grant,
      model: nameOf(to.route),
      after: isFallback && end !== null ? end : job.after,
      route: {
        routed: { ...routed, choice },
        tried: [...tried, to.route.routeId],
        from: { run_id: run.run_id, kind, notice },
      },
    },
  };
}

/** Whether another allowed model goes on when the provider of this run takes nothing more. */
export const goesOverAtLimit = ({ route, team }: Job): boolean =>
  team === undefined &&
  route !== undefined &&
  route.routed.choice.eligible.length > 1 &&
  fallbackFrom(route.routed.choice, "rate_limit", route.tried, route.routed.rules).to !== null;

function detourFor(
  { state_reason }: Receipt,
  { choice, rules }: Routed,
  tried: readonly string[],
): Detour | { readonly to: null; readonly why: string } | null {
  // Whoever has one model has nobody to ask.
  if (choice.eligible.length < 2) return null;
  const failure = failureIn(state_reason);
  if (failure !== null) return fallbackFrom(choice, failure, tried, rules);
  if (state_reason !== "repeated_failure") return null;
  return escalationFrom(choice, MAX_IDENTICAL_FAILURES, tried, rules);
}

/** For an agent of a larger task, which has no decision of its own. The kernel holds the limits of the task for all its agents together. */
const knownIn = ({
  usage,
}: Receipt): Pick<RouteRecord["charged"], "tokens" | "cost_usd_at_most"> => ({
  tokens:
    (usage.input_uncached_tokens ?? 0) +
    (usage.input_cached_tokens ?? 0) +
    (usage.output_tokens ?? 0),
  cost_usd_at_most: usage.cost_usd ?? 0,
});

/** What the runs before have not used. The kernel holds tokens and money for all of them together, and this holds the rest. */
function left(
  caps: ContractTypes["BudgetCaps"],
  receipt: Receipt,
  story: Story,
  /** By the budget of the kernel, in which a request without an answer counts with the most that it can have used. The receipt says only
   * what is known, and after an outage that is nothing. */
  charged: Pick<RouteRecord["charged"], "tokens" | "cost_usd_at_most">,
): ContractTypes["BudgetCaps"] | null {
  const used = {
    max_tokens: charged.tokens,
    max_turns: story.turns.length,
    max_wall_ms: Math.max(0, Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc)),
    // A cost without a bound leaves nothing: only a model without a price goes on then.
    max_cost_usd: charged.cost_usd_at_most ?? caps.max_cost_usd ?? 0,
  };
  const rest: { -readonly [K in keyof typeof caps]: (typeof caps)[K] } = { ...caps };
  for (const name of Object.keys(used) as (keyof typeof used)[]) {
    const limit = caps[name];
    if (limit === undefined) continue;
    const remains = limit - used[name];
    // What costs nothing goes on also when no money is left.
    if (remains <= 0 && name !== "max_cost_usd") return null;
    rest[name] = name === "max_cost_usd" ? Math.max(0, remains) : Math.floor(remains);
  }
  return rest;
}

/** The last entry that the run has written into its conversation, or null when it wrote none. */
async function lastOf(
  system: System,
  { run_id, session_id }: Job["grant"]["run"],
): Promise<string | null> {
  const { nodes } = await new SessionTrees(system).read(session_id);
  return nodes.findLast((node) => node.run_id === run_id)?.entry.entry_id ?? null;
}

async function relayOf(
  system: System,
  { session_id, goal, project }: TaskContract,
  story: Story,
  end: string | null,
): Promise<string> {
  const trees = new SessionTrees(system);
  const history = end === null ? null : await trees.goTo(await trees.read(session_id), end);
  const calls = story.turns.flatMap((turn) => turn.calls);
  const failed = calls.findLast(({ ok }) => ok === false);
  const git = await readGit(gitIn(project.root)).catch(() => null); // intentionally ignored: then nobody says which files changed
  return relayText({
    goal,
    failure: failureTextIn(history) ?? failed?.code ?? "its answers could not be used",
    times: MAX_IDENTICAL_FAILURES,
    tried: [
      ...new Set(
        calls.map(
          ({ tool, summary, ok }) => `${summary || tool}${ok === false ? " (failed)" : ""}`,
        ),
      ),
    ],
    changed: git?.changed ?? [],
  });
}

/** The words of the last failure, as the first model has read them. */
function failureTextIn(history: History | null): string | null {
  const last = history?.messages.findLast(
    (message) => message.role === "toolResult" && message.isError,
  );
  if (last === undefined || last.role !== "toolResult") return null;
  const text = last.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return text.trim() === "" ? null : text;
}

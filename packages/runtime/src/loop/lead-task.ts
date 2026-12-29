/**
 * A run that asks no model itself (plan §8.3). A program leads it, and runs below it do the work. For everybody else it is a run like any
 * other: it has a goal, a time, checks that decide, a receipt, and a conversation with which somebody can go on.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type ContractTypes, canonicalJson, decode } from "@harness/protocol";
import { type Clock, systemClock } from "../clock.ts";
import { codeOf, RuntimeError } from "../errors.ts";
import type {
  Interruption,
  NewEvent,
  ResultReceipt,
  RunEvent,
  RunStore,
  WrittenEvent,
} from "../kernel/run-store.ts";
import { RunControl } from "./control.ts";
import { Journal, type Observer } from "./journal.ts";
import type { CheckResult, CheckRunner, TaskContract } from "./ports.ts";
import { receiptOf, type Undone } from "./receipt.ts";
import type { RunResult } from "./run-task.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { endOfTime, NO_USE, timeForChecks, type Usage } from "./spend.ts";
import { repairText, runChecks, verdict } from "./verify.ts";

/** Whoever leads the task throws this when nobody goes on with it. */
export class TaskOver extends Error {
  readonly terminal: Exclude<ContractTypes["TerminalState"], "succeeded">;
  readonly reason: string;

  constructor(terminal: TaskOver["terminal"], reason: string) {
    super(`the task is over: ${reason}`);
    this.name = "TaskOver";
    this.terminal = terminal;
    this.reason = reason;
  }
}

/** What the program that leads the task has in its hands. */
export interface Leading {
  /** What earlier workers of this run have written. */
  readonly events: readonly RunEvent[];
  /** Aborted as soon as the run is to end. */
  readonly signal: AbortSignal;
  append(event: NewEvent): Promise<WrittenEvent>;
  /** What was kept with an event (`NewEvent.message`), by the handles in its payload. */
  read(handles: readonly string[]): Promise<string>;
  /** Until when somebody else may work for it. After that the checks have their time. Null without a limit. */
  readonly until: number | null;
  /** Runs the checks of the contract. The answer is what did not pass, in words, or null when the run may succeed. */
  check(): Promise<string | null>;
  /** The work goes on after a check, so what the check has said is not true any more. */
  goOn(): Promise<void>;
}

/** The last words of the task. */
export interface LastWords {
  readonly text: string;
  /** One of the runs below has worked in the conversation of this run, so the words are there already. */
  readonly isSaid: boolean;
  /** The reason of the receipt when work is left that nobody has done. No check of the task has to see that. */
  readonly left?: string;
}

export interface LeadDeps {
  readonly store: RunStore;
  readonly checks: CheckRunner;
  /** What the runs below have used. It is asked once, before the receipt. */
  readonly usage: () => Promise<Usage>;
  readonly undone?: Undone;
  /**
   * The project of the run is a copy that this program has made, and that is cleaned before each check. All that such a run begins itself are
   * checks, so it does not matter there how far one came whose worker was lost: it runs again from its beginning.
   */
  readonly isInCopy?: boolean;
  readonly signal?: AbortSignal;
  readonly observe?: Observer;
  readonly clock?: Clock;
  readonly graceMs?: number;
}

export type Lead = (at: Leading) => Promise<LastWords>;

/**
 * Leads a task to its end, or goes on with one that another worker has left. As `runTask` it throws only when there can be no receipt. An
 * error of `lead` is one of those: the run stays open then, and somebody can take it over.
 */
export async function leadTask(
  given: TaskContract,
  deps: LeadDeps,
  lead: Lead,
): Promise<Omit<RunResult, "flagsFired" | "nearLimits">> {
  const contract = decode("TaskContract", given);
  const { store, clock = systemClock, graceMs = DEFAULT_SETTINGS.graceMs } = deps;
  const { run, events } = await store.open();
  if (canonicalJson(run.contract) !== canonicalJson(contract))
    throw new RuntimeError("ERR_CONTRACT_CHANGED", "the record has another contract for this run");
  const control = new RunControl();
  const journal = new Journal(store, deps.observe);
  control.listenToStore(store.interrupted);
  control.listenToCaller(deps.signal);
  const end = endOfTime(contract, run.created_at, graceMs);
  const stopTimer =
    end === null
      ? () => undefined
      : clock.after(end.at - clock.now(), () => control.end("budget_exhausted", end.reason));
  const until = end === null ? null : end.at - timeForChecks(end.at - Date.parse(run.created_at));

  let results: CheckResult[] | null = null;
  const check = async () => {
    await journal.event({
      type: "status",
      payload: { phase: "verifying" },
      // It is there already when nothing has happened since the last look.
      ...(results === null ? { nextState: "verifying" } : {}),
    });
    const timing = { clock, graceMs };
    const checks = contract.acceptance_checks;
    results = await runChecks(checks, deps.checks, journal, control.signal, timing);
    if (verdict(checks, results) === "check_failed") return repairText(checks, results);
    // No work brings an opinion that a model did not give. The receipt says that it is missing.
    const others = checks.filter(({ kind }) => kind !== "model");
    return verdict(others, results) === null ? null : "Nobody could run the checks.";
  };
  const goOn = async () => {
    if (results === null) return;
    results = null;
    await journal.event({ type: "status", payload: { phase: "repair" }, nextState: "running" });
  };

  /** True when the run goes on with it. Its commands have ended before anybody could take it over. */
  const leavesOldChecks = async (): Promise<boolean> => {
    const { openEffects } = await store.account();
    if (openEffects.length === 0) return false;
    // In the folder of a person something may be half done, and only the person can look.
    if (deps.isInCopy !== true) throw new TaskOver("failed", "effect_unknown");
    for (const { effect_id } of openEffects) await store.reconcile(effect_id);
    const effects = openEffects.map(({ effect_id }) => ({ effect_id, seen: "unknown" }));
    const payload = { phase: "reconciled", effects };
    await journal.event({ type: "status", payload, nextState: "running" });
    return true;
  };

  const work = async (): Promise<LastWords> => {
    const begun = events.some(
      ({ payload }) => (payload as { phase?: unknown }).phase === "started",
    );
    const goesOn =
      run.state === "running" || (run.state === "reconciling" && (await leavesOldChecks()));
    await journal.event({
      type: "status",
      payload: { phase: begun ? "resumed" : "started" },
      ...(goesOn ? {} : { nextState: "running" }),
    });
    const append = (event: NewEvent) => journal.event(event);
    const words = await lead({
      ...{ events, signal: control.signal, append, until, check, goOn },
      read: (handles) => store.read(handles),
    });
    if (results === null && control.stop === null) await check();
    // What a check has seen says more, so it comes first.
    if (words.left !== undefined && verdict(contract.acceptance_checks, results ?? []) === null)
      control.end("failed", words.left);
    return words;
  };

  try {
    let words: LastWords | null = null;
    let handles: readonly string[] = [];
    try {
      words = await work();
    } catch (error) {
      // When the run has ended, whatever broke off because of it is no error of its own.
      if (error instanceof TaskOver) control.end(error.terminal, error.reason);
      else if (control.stop === null) throw error;
    }
    const { stop } = control;
    if (stop?.kind === "broken") throw stop.error;
    const answer = words?.text ?? "";
    if (stop?.kind === "ended") return { receipt: await standing(store), answer };
    // Whoever follows this run has not seen the runs in which it was written.
    if (answer !== "") journal.text(answer);
    if (words?.isSaid === false) {
      const goal = { role: "user", content: contract.goal, timestamp: clock.now() } as const;
      await journal.input(goal, 1, "user", { below: run.parent_run_id !== undefined });
      handles = await journal.answer(saidBy(answer, clock.now()), 1, NOTHING_USED, null);
    }
    await journal.flush();
    const receipt = await store.finish(
      receiptOf(contract, {
        ...{ stop, results: results ?? [], answer: handles },
        ...(await store.account()),
        canRewind: await store.canRewind(),
        undone: stop === null ? ((await deps.undone?.(results ?? [])) ?? null) : null,
        ...{ usage: await deps.usage(), startedUtc: run.created_at, nowMs: clock.now() },
      }),
    );
    return { receipt, answer };
  } catch (error) {
    const why = store.interrupted.reason as Interruption | undefined;
    if (why?.kind === "lost" || codeOf(error) === "ERR_STALE_LEASE") throw error;
    const stands = await store.receipt().catch(() => null); // intentionally ignored: the first error is thrown
    if (stands !== null) return { receipt: stands, answer: "" };
    throw error;
  } finally {
    stopTimer();
    control.dispose();
  }
}

async function standing(store: RunStore): Promise<ResultReceipt> {
  const receipt = await store.receipt();
  if (receipt === null)
    throw new RuntimeError("ERR_RECORD_GONE", "the run ended without a receipt");
  return receipt;
}

const NOTHING_USED = { usage: NO_USE, tokens: 0, cost: 0 };

/** The words of the program in the form of an answer, so that a model that goes on with the conversation reads them as one. */
const saidBy = (text: string, timestamp: number): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  ...{ api: "openai-completions", provider: "none", model: "none" },
  usage: {
    ...{ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp,
});

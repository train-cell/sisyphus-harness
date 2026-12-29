/**
 * A whole run with its hooks. The loop of the runtime knows no hooks, so they stand at the places that it is given from
 * outside: the record tells when the run begins and is about to end, the steering brings new words of the user, the host and
 * the gate see every call.
 */
import { canonicalJson } from "@harness/protocol";
import {
  Cancelled,
  type Clock,
  DEFAULT_SETTINGS,
  type NewEvent,
  type ResultReceipt,
  type RunDeps,
  type RunResult,
  type RunStore,
  runTask,
  systemClock,
  type TaskContract,
  type Told,
  type Values,
  type WaitingMessage,
} from "@harness/runtime";
import { codeOf } from "./errors.ts";
import type { HookEvent } from "./events.ts";
import { HOOKS_FLAG } from "./flags.ts";
import type { RunHooks } from "./hooks.ts";
import type { HookInput } from "./rights.ts";
import { endOfRun, LATE, within } from "./time.ts";
import { type Asker, mayGoOn, withHooks } from "./tools.ts";

export interface HookedRunOptions {
  readonly hooks: RunHooks;
  readonly asker?: Asker;
  /**
   * False when the host asks the hooks itself, as `packages/tools` does with `toolHooks`. Otherwise each call would be asked about
   * twice.
   */
  readonly aroundTools?: boolean;
}

export interface HookedResult extends RunResult {
  /** What a hook has refused at the start of the run, or null. Then the model was asked nothing. */
  readonly refused: string | null;
}

/** All hooks at the end of a run together. */
const END_MS = 10_000;
/** What the kernel may need after that to end a stubborn hook, and what the receipt needs. */
const AFTER_END_MS = 8_000;
const SHORTEST_MS = 500;
/** The runtime ends the run first. Otherwise words that no guard has seen could go to the model in the moment between. */
const AFTER_THE_RUNTIME_MS = 50;
/** What the receipt itself needs before the deadline. */
const RECEIPT_MS = 1_500;
/** The state reason of the contract for a run with an effect whose end nobody knows. */
const UNKNOWN = "effect_unknown";

export async function runWithHooks(
  contract: TaskContract,
  deps: RunDeps,
  options: HookedRunOptions,
): Promise<HookedResult> {
  const run = new HookedRun(contract, deps, options);
  const result = await runTask(contract, run.deps()).finally(() => run.dispose());
  const { fired } = options.hooks;
  const own = fired === 0 ? {} : { [HOOKS_FLAG.flag_id]: fired };
  return { ...result, flagsFired: { ...result.flagsFired, ...own }, refused: run.refused };
}

/** The input of an event that is about no tool. */
export function eventInput(
  event: HookEvent,
  contract: TaskContract,
  facts: Values,
  prompt?: string,
): HookInput {
  return {
    event,
    session_id: contract.session_id,
    run_id: contract.run_id,
    project_id: contract.project.project_id,
    ...(prompt === undefined ? {} : { prompt }),
    arguments: facts,
  };
}

class HookedRun {
  readonly #contract: TaskContract;
  readonly #deps: RunDeps;
  readonly #options: HookedRunOptions;
  readonly #clock: Clock;
  readonly #refusal = new AbortController();
  /** The time of the run is over. The runtime ends it then, and no hook may hold it up. */
  readonly #timeIsOver = new AbortController();
  #stopTimer: (() => void) | null = null;
  readonly #graceMs: number;
  /** The end of the run, from wherever it comes. */
  readonly #stopped: AbortSignal;
  /** The goal went to the model before, so the hooks have seen it. */
  #goalWasSent = false;
  #hasBegun = false;
  /** What the hooks have said about each message that waited for this run, by its ID. */
  readonly #answers = new Map<string, Promise<boolean>>();
  /** Nobody knows how a hook ended, so the run changes nothing more. */
  #isLost = false;
  refused: string | null = null;

  constructor(contract: TaskContract, deps: RunDeps, options: HookedRunOptions) {
    this.#contract = contract;
    this.#deps = deps;
    this.#options = options;
    this.#clock = deps.clock ?? systemClock;
    const given = [
      deps.signal,
      deps.store.interrupted,
      this.#refusal.signal,
      this.#timeIsOver.signal,
    ];
    this.#stopped = AbortSignal.any(given.filter((signal) => signal !== undefined));
    const { hooks } = options;
    // A hook after a tool runs in the time that the runtime gives the tool to stop, so it gets less than half of that.
    const stopMs = deps.settings?.graceMs ?? DEFAULT_SETTINGS.graceMs;
    hooks.patienceMs = Math.min(hooks.patienceMs, Math.floor(stopMs * 0.4));
    this.#graceMs = stopMs;
    hooks.watch = {
      unknown: () => this.#unknown(),
      afterCrash: (before) => this.#lookForLost(before),
    };
  }

  dispose(): void {
    this.#stopTimer?.();
  }

  deps(): RunDeps {
    const { steering, inbox, signal, host, gate } = this.#deps;
    const { hooks, asker, aroundTools = true } = this.#options;
    const own = this.#refusal.signal;
    return {
      ...this.#deps,
      ...(aroundTools ? withHooks(host, gate, hooks, asker) : {}),
      store: this.#store(),
      signal: signal === undefined ? own : AbortSignal.any([signal, own]),
      ...(steering === undefined ? {} : { steering: async () => this.#allowed(await steering()) }),
      ...(inbox === undefined ? {} : { inbox: async () => this.#allowedOf(await inbox()) }),
    };
  }

  /** The same record. Two of its steps wait for hooks: the first event of this worker, and the receipt. */
  #store(): RunStore {
    const { store } = this.#deps;
    return {
      runId: store.runId,
      interrupted: store.interrupted,
      open: async () => {
        const opened = await store.open();
        this.#goalWasSent = opened.events.some(isGoal);
        // A worker that takes the run over goes on after the last turn that it had.
        this.#options.hooks.turn = opened.events.reduce(
          (last, { payload: { phase, turn } }) =>
            phase === "request" && typeof turn === "number" ? Math.max(last, turn) : last,
          0,
        );
        this.#limitTime(opened.run.created_at);
        return opened;
      },
      withoutKeys: (asked) => store.withoutKeys(asked),
      append: async (event) => {
        const written = await store.append(this.#isLost ? withoutMove(event) : event);
        const { phase, turn } = event.payload;
        if (phase === "request" && typeof turn === "number") this.#options.hooks.turn = turn;
        if (!this.#hasBegun && isBegin(event)) {
          this.#hasBegun = true;
          await this.#begin(phase === "started" ? "start" : "resume");
        }
        return written;
      },
      text: (text) => store.text(text),
      dispatch: (effectId) => store.dispatch(effectId),
      settle: (effectId, outcome) => store.settle(effectId, outcome),
      reconcile: (effectId) => store.reconcile(effectId),
      reserve: (wish) => store.reserve(wish),
      settleCharge: (chargeId, end) => store.settleCharge(chargeId, end),
      limitsUsed: (providerId) => store.limitsUsed(providerId),
      account: () => store.account(),
      canRewind: () => store.canRewind(),
      keep: (content) => store.keep(content),
      read: (handles) => store.read(handles),
      bytes: (handles) => store.bytes(handles),
      receipt: () => store.receipt(),
      finish: (receipt) => this.#finish(receipt),
      close: () => store.close(),
    };
  }

  /**
   * A hook is a command of the run. When the kernel cannot say how it ended, the run waits until somebody has looked, and no
   * worker may go on with it. So it ends here, with a receipt that names the effect. It cannot be the effect of a tool: a
   * change runs alone, and what it left open was there before its hooks began.
   */
  async #lookForLost(before: ReadonlySet<string>): Promise<void> {
    const now = await this.#unknown();
    if ([...now].every((id) => before.has(id))) return;
    this.#isLost = true;
    this.#refusal.abort(new Cancelled(UNKNOWN));
  }

  async #unknown(): Promise<ReadonlySet<string>> {
    const { openEffects } = await this.#deps.store.account();
    const unknown = openEffects.filter(({ state }) => state === "unknown");
    return new Set(unknown.map(({ effect_id }) => effect_id));
  }

  /** The same end of the time as in the runtime, and a moment later. */
  #limitTime(createdAt: string): void {
    const end = endOfRun(this.#contract, createdAt, this.#graceMs);
    if (end === null) return;
    const left = Math.max(0, end - this.#clock.now()) + AFTER_THE_RUNTIME_MS;
    this.#stopTimer = this.#clock.after(left, () => this.#timeIsOver.abort());
  }

  /** Before the first request of this worker. A refusal ends the run, and no model has seen anything of it. */
  async #begin(source: "start" | "resume"): Promise<void> {
    const { mode, goal } = this.#contract;
    let refusal = await this.#refusalOf(
      this.#input("SessionStart", { source, mode }),
      "the session",
    );
    if (refusal === null && !this.#goalWasSent) {
      refusal = await this.#refusalOf(
        this.#input("UserPromptSubmit", { source: "goal" }, goal),
        "the task",
      );
    }
    if (refusal === null || this.#stopped.aborted) return;
    this.refused = refusal;
    this.#refusal.abort(new Cancelled("hook_denied"));
  }

  /** Null when nothing is against it. Not knowing is a refusal. */
  async #refusalOf(input: HookInput, summary: string): Promise<string | null> {
    try {
      const { hooks, asker } = this.#options;
      const { verdict, reason } = await hooks.dispatch(input, this.#stopped);
      if (verdict === "allow") return null;
      if (verdict === "deny") return reason;
      const question = { event: input.event, summary, reason };
      const asked = mayGoOn(asker, question, this.#stopped);
      const decision = await within(asked, this.#stopped, this.#clock, hooks.patienceMs);
      if (decision === LATE) return "the run was stopped, and nobody had answered";
      return decision.allow ? null : decision.reason;
    } catch (error) {
      return `the hooks could not be asked: ${codeOf(error)}`;
    }
  }

  /** New words of the user on their way to the model. What a hook refuses is left out, and the record says so. */
  async #allowed(all: readonly Told[]): Promise<readonly Told[]> {
    const allowed: Told[] = [];
    for (const told of all) {
      const text = typeof told === "string" ? told : told.text;
      if (this.#stopped.aborted) break;
      const input = this.#input("UserPromptSubmit", { source: "steering" }, text);
      const refusal = text === "" ? null : await this.#refusalOf(input, "a message of the user");
      if (refusal === null) allowed.push(told);
      else if (!this.#stopped.aborted) await this.#note("prompt_refused", refusal);
    }
    return allowed;
  }

  /** The same for what waits for this run in the record. The end of a job is nobody's word, and no hook is asked about it. */
  async #allowedOf(waiting: readonly WaitingMessage[]): Promise<readonly WaitingMessage[]> {
    const allowed: WaitingMessage[] = [];
    for (const message of waiting) {
      if (message.holds && !(await this.#mayCome(message))) continue;
      allowed.push(message);
    }
    return allowed;
  }

  /** The line is looked at before each request and each change, and a message is asked about once. */
  #mayCome(message: WaitingMessage): Promise<boolean> {
    const known = this.#answers.get(message.id);
    if (known !== undefined) return known;
    const answer = this.#ask(message);
    this.#answers.set(message.id, answer);
    return answer;
  }

  async #ask({ id, text }: WaitingMessage): Promise<boolean> {
    if (this.#stopped.aborted) return false;
    const input = this.#input("UserPromptSubmit", { source: "steering" }, text);
    const refusal = await this.#refusalOf(input, "a message of the user");
    if (refusal === null) return true;
    // The run is over, and nobody has refused the message. It waits for the next one.
    if (this.#stopped.aborted) return false;
    try {
      // It leaves the line with this note, or it would begin the next task.
      await this.#note("prompt_refused", refusal, id);
    } catch (error) {
      // The person has taken it back meanwhile.
      if (codeOf(error) !== "ERR_NOT_FOUND") throw error;
    }
    return false;
  }

  #note(phase: string, reason: string, delivers?: string): Promise<unknown> {
    const payload = { phase, reason: reason.toWellFormed() };
    const message = delivers === undefined ? {} : { message: { delivers } };
    return this.#deps.store.append({ type: "status", payload, ...message });
  }

  /** The hooks of the end come before the receipt, because afterwards the kernel starts nothing for this run. */
  async #finish(given: ResultReceipt): Promise<ResultReceipt> {
    const { store } = this.#deps;
    // From outside a run can only be cancelled. Here it was no wish of anybody.
    const isLost = given.terminal_state === "cancelled" && given.state_reason === UNKNOWN;
    const receipt: ResultReceipt = isLost ? { ...given, terminal_state: "failed" } : given;
    if (this.refused !== null) await this.#note("run_refused", this.refused);
    const { terminal_state, state_reason } = receipt;
    const facts = {
      state: terminal_state,
      ...(state_reason === undefined ? {} : { reason: state_reason }),
    };
    await this.#atTheEnd(async (signal) => {
      const { hooks } = this.#options;
      if (terminal_state === "failed") await hooks.tell(this.#input("OnError", facts), signal);
      await hooks.tell(this.#input("Stop", facts), signal);
    });
    await this.#options.hooks.settled(
      Math.max(0, Math.min(AFTER_END_MS, this.#left() - RECEIPT_MS)),
    );
    return store.finish(await this.#withOpenEffects(receipt));
  }

  /** Until the deadline. After it the kernel takes no receipt. */
  #left(): number {
    const { deadline_utc } = this.#contract;
    const end = deadline_utc === undefined ? Number.POSITIVE_INFINITY : Date.parse(deadline_utc);
    return end - this.#clock.now();
  }

  /** In a limited time, so that no hook costs the run its receipt. */
  async #atTheEnd(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const time = Math.min(END_MS, this.#left() - AFTER_END_MS);
    if (time < SHORTEST_MS) {
      const text =
        "the hooks of the end were left out, because the deadline of the run is too near";
      this.#options.hooks.report({ hook_id: null, event: "Stop", text });
      return;
    }
    const limit = new AbortController();
    const stopTimer = this.#clock.after(time, () => limit.abort());
    try {
      await work(AbortSignal.any([limit.signal, this.#deps.store.interrupted]));
    } finally {
      stopTimer();
    }
  }

  /**
   * A hook is a command of the run. When nobody knows how one of the last hooks ended, its effect is open, and a receipt that
   * does not name it is refused.
   */
  async #withOpenEffects(receipt: ResultReceipt): Promise<ResultReceipt> {
    const { openEffects } = await this.#deps.store.account();
    if (canonicalJson(openEffects) === canonicalJson(receipt.outstanding_effects)) return receipt;
    const outstanding_effects = [...openEffects];
    if (receipt.terminal_state !== "succeeded") return { ...receipt, outstanding_effects };
    return {
      ...receipt,
      terminal_state: "failed",
      state_reason: UNKNOWN,
      outstanding_effects,
    };
  }

  #input(event: HookEvent, facts: Values, prompt?: string): HookInput {
    return eventInput(event, this.#contract, facts, prompt);
  }
}

/** The same event, for a run that stays where it is: it has an open effect, and the kernel would refuse the move. */
function withoutMove({ nextState: _left, ...event }: NewEvent): NewEvent {
  return event;
}

/** The first event with which a worker says that the run goes on. */
function isBegin({ payload }: NewEvent): boolean {
  return (
    payload.phase === "started" || payload.phase === "resumed" || payload.phase === "reconciled"
  );
}

type OpenedRun = Awaited<ReturnType<RunStore["open"]>>;

function isGoal({ payload }: OpenedRun["events"][number]): boolean {
  const { phase, role } = payload as { readonly phase?: unknown; readonly role?: unknown };
  return phase === "input" && role === "user";
}

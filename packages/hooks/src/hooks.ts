/**
 * Asks the hooks of an event, one after the other in their fixed order, and joins their answers (plan H5): a refusal beats a
 * question, a question beats an allowance, and a change is judged again before the next hook sees it. An allowance of a hook
 * says only that this hook has nothing against it. It never beats a rule, a mode or a ring.
 */
import { canonicalJson, canonicalSha256, decode } from "@harness/protocol";
import { type Clock, systemClock, type Values } from "@harness/runtime";
import { failed, type Heard, readAnswer } from "./answer.ts";
import { codeOf, HookError, messageOf } from "./errors.ts";
import { canRefuse, type HookEvent, isSecurity } from "./events.ts";
import type { HookLog } from "./log.ts";
import { type HookInput, needsMore, type Recheck, type Right } from "./rights.ts";
import type { HookRunner } from "./runner.ts";
import type { ActiveHook, HookSet } from "./set.ts";
import { LATE, within } from "./time.ts";

export interface Answer {
  readonly verdict: "allow" | "ask" | "deny";
  /** Why it is refused, or why somebody has to be asked. Empty for an allowance. */
  readonly reason: string;
  /** The arguments to go on with. */
  readonly values: Values;
  readonly changed: boolean;
}

/** For the person at a surface: a hook that is blocked, failed or refused. */
export interface HookProblem {
  /** Null when it is not about one hook, for example when the record cannot be written. */
  readonly hook_id: string | null;
  readonly event: HookEvent;
  readonly text: string;
}

export interface RunHooksOptions {
  readonly set: Pick<HookSet, "of">;
  readonly runner: HookRunner;
  readonly log: HookLog;
  /** Judges changed arguments again. Without it no hook can change anything. */
  readonly recheck?: Recheck;
  readonly onProblem?: (problem: HookProblem) => void;
  readonly clock?: Clock;
}

/** The record of the run, as far as a hook can leave something open in it. */
export interface RunWatch {
  /** The effects whose end nobody knows, before the hooks of an event begin. */
  unknown(): Promise<ReadonlySet<string>>;
  /** After a hook that gave no answer. What was unknown before it is not its work. */
  afterCrash(before: ReadonlySet<string>): Promise<void>;
}

/** So long a hook may still take after the run was stopped. Then nobody waits for it here, and the runner goes on ending it. */
const PATIENCE_MS = 2_000;
const NOTHING: ReadonlySet<string> = new Set();

/** What one hook did to the call. */
interface Effect {
  readonly verdict: Answer["verdict"];
  readonly reason: string;
  readonly values: Values;
}

export class RunHooks {
  readonly #options: RunHooksOptions;
  /** The turn that a hook belongs to when its caller does not say. */
  turn = 0;
  /** Set by whoever runs the run. */
  watch: RunWatch | null = null;
  /** Shorter than the time that the runtime gives a tool to stop, because hooks run inside of that. */
  patienceMs = PATIENCE_MS;
  readonly #clock: Clock;
  /** Hooks that were told to stop and have not ended yet. */
  readonly #left = new Set<Promise<void>>();
  #fired = 0;

  constructor(options: RunHooksOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
  }

  get log(): HookLog {
    return this.#options.log;
  }

  /** How often a hook has changed what the run did: a refusal, a question or other arguments. */
  get fired(): number {
    return this.#fired;
  }

  /**
   * One event. It throws only when nobody may go on: the signal came, or the record cannot be written.
   * Whoever asks before something happens takes that as a refusal.
   */
  async dispatch(given: HookInput, signal: AbortSignal, turn = this.turn): Promise<Answer> {
    const hooks = await this.#options.set.of(given.event, given.tool_name);
    const first = given.arguments as Values;
    // Without a hook nothing is looked at, also not a request that no hook could read.
    if (hooks.length === 0) return { verdict: "allow", reason: "", values: first, changed: false };
    // A tool can leave an effect that nobody knows the end of, and the hooks after it must not answer for that one.
    const before = canRefuse(given.event) ? NOTHING : ((await this.watch?.unknown()) ?? NOTHING);
    const { input, unfit } = readable(given);
    let values = first;
    const questions: string[] = [];
    for (const hook of hooks) {
      if (signal.aborted) throw new HookError("ERR_HOOK_STOPPED", "the run was stopped");
      const now = { ...input, arguments: values };
      const { heard, durationMs, outputBytes } =
        unfit === null
          ? await this.#ask(hook, now, signal, before)
          : { heard: unfit, durationMs: 0, outputBytes: 0 };
      const { heard: judged, effect } = await this.#judge(hook, input, now, heard, signal);
      const text = judged.problem ?? (effect.verdict === "deny" ? effect.reason : null);
      if (text !== null) {
        this.report({ hook_id: hook.manifest.hook_id, event: input.event, text });
      }
      await this.#options.log.add({
        input: now,
        execution: {
          hook_id: hook.manifest.hook_id,
          event: input.event,
          status: judged.status,
          ...(judged.decision === null ? {} : { decision: judged.decision }),
          duration_ms: durationMs,
          output_bytes: outputBytes,
        },
        security: isSecurity(hook.manifest),
        beforeSha256: canonicalSha256(values),
        afterSha256: canonicalSha256(effect.values),
        verdict: effect.verdict,
        problem: judged.problem,
        turn,
      });
      if (effect.verdict !== "allow" || effect.values !== values) this.#fired += 1;
      if (effect.verdict === "deny") {
        // Nothing beats a refusal, so no later hook is asked.
        return { verdict: "deny", reason: effect.reason, values: first, changed: false };
      }
      if (effect.verdict === "ask") questions.push(effect.reason);
      values = effect.values;
    }
    return {
      verdict: questions.length > 0 ? "ask" : "allow",
      reason: questions.join("; "),
      values,
      // One hook can take back what another one has changed.
      changed: canonicalJson(values) !== canonicalJson(first),
    };
  }

  /**
   * An event that only tells what has happened. Whatever goes wrong is told to the surface, and it changes nothing: what has
   * happened does not become undone by a hook.
   */
  async tell(input: HookInput, signal: AbortSignal, turn = this.turn): Promise<void> {
    try {
      await this.dispatch(input, signal, turn);
    } catch (error) {
      const text = `${codeOf(error)}: ${messageOf(error)}`;
      this.report({ hook_id: null, event: input.event, text });
    }
  }

  /** Waits until no hook is left, or until the time is over. */
  async settled(ms: number): Promise<void> {
    if (this.#left.size === 0) return;
    const over = Promise.withResolvers<void>();
    const stopTimer = this.#clock.after(ms, over.resolve);
    await Promise.race([Promise.all(this.#left), over.promise]);
    stopTimer();
  }

  report(problem: HookProblem): void {
    this.#options.onProblem?.(problem);
  }

  /** Runs one hook. Whatever goes wrong with it is an answer too. */
  async #ask(
    { manifest, words, problem }: ActiveHook,
    input: HookInput,
    signal: AbortSignal,
    before: ReadonlySet<string>,
  ): Promise<{ heard: Heard; durationMs: number; outputBytes: number }> {
    if (words === null) {
      const text = `it does not run, because ${problem}`;
      return { heard: failed("invalid", text), durationMs: 0, outputBytes: 0 };
    }
    const begin = this.#clock.now();
    const going = this.#options.runner.run(
      { words, input: canonicalJson(input), timeoutMs: manifest.timeout_ms },
      signal,
    );
    try {
      const end = await within(going, signal, this.#clock, this.patienceMs);
      if (end === LATE) {
        this.#leave(going, input.event, before);
        const text = "it was told to stop and did not end in time";
        const durationMs = Math.max(0, Math.round(this.#clock.now() - begin));
        return { heard: failed("crash", text), durationMs, outputBytes: 0 };
      }
      const heard = readAnswer(manifest.event, end);
      return { heard, durationMs: end.durationMs, outputBytes: end.outputBytes };
    } catch (error) {
      const stopped = signal.aborted;
      await this.watch?.afterCrash(before);
      if (stopped) throw new HookError("ERR_HOOK_STOPPED", "the run was stopped");
      const text = `it could not run: ${codeOf(error)}: ${messageOf(error)}`;
      return { heard: failed("crash", text), durationMs: 0, outputBytes: 0 };
    }
  }

  /** Nobody waits for this hook now. How it ends still counts, because it can leave an effect open. */
  #leave(going: Promise<unknown>, event: HookEvent, before: ReadonlySet<string>): void {
    const ended = going
      .then(
        () => undefined,
        () => this.watch?.afterCrash(before),
      )
      .catch((error: unknown) => {
        this.report({ hook_id: null, event, text: `${codeOf(error)}: ${messageOf(error)}` });
      })
      .finally(() => this.#left.delete(ended));
    this.#left.add(ended);
  }

  /** What the answer of one hook means. `first` is the call of the model, `now` the one that this hook saw. */
  async #judge(
    { manifest }: ActiveHook,
    first: HookInput,
    now: HookInput,
    heard: Heard,
    signal: AbortSignal,
  ): Promise<{ heard: Heard; effect: Effect }> {
    const values = now.arguments as Values;
    const name = manifest.hook_id;
    const effect = (verdict: Effect["verdict"], reason = "", next = values): Effect => ({
      verdict,
      reason: reason === "" ? "" : `the hook ${name}: ${reason}`,
      values: next,
    });
    const after = (one: Heard): { heard: Heard; effect: Effect } => {
      const closes = isSecurity(manifest);
      return { heard: one, effect: closes ? effect("deny", one.problem ?? "") : effect("allow") };
    };
    const { decision } = heard;
    if (heard.status !== "ok" || decision === null) return after(heard);
    if (decision.action === "deny" || decision.action === "ask") {
      return { heard, effect: effect(decision.action, decision.reason) };
    }
    if (decision.action !== "modify") return { heard, effect: effect("allow") };
    const next = decision.changed_arguments as Values;
    if (canonicalJson(next) === canonicalJson(values)) return { heard, effect: effect("allow") };
    const { recheck } = this.#options;
    const changed = { ...first, arguments: next };
    const misfit = recheck === undefined ? "nobody here can judge it" : recheck.misfit(changed);
    if (recheck === undefined || misfit !== null) {
      const problem = `its change of the arguments is refused: ${misfit}`;
      return after({ status: "invalid", decision, problem });
    }
    let before: Right;
    let needs: Right;
    try {
      // Always against the call of the model, never against the last change. So small steps lead nowhere.
      before = await recheck.right(first, signal);
      needs = await recheck.right(changed, signal);
    } catch (error) {
      if (signal.aborted) throw new HookError("ERR_HOOK_STOPPED", "the run was stopped");
      const problem = `nobody could judge its change: ${codeOf(error)}: ${messageOf(error)}`;
      return after({ status: "invalid", decision, problem });
    }
    if (before.verdict === "deny") {
      return { heard, effect: effect("deny", `the call was refused before it: ${before.reason}`) };
    }
    if (needs.verdict === "deny") {
      return { heard, effect: effect("deny", `its change is not allowed: ${needs.reason}`) };
    }
    if (needsMore(needs, before)) {
      const why = `its change needs more than the call of the model did: ${needs.reason}`;
      return { heard, effect: effect("ask", why, next) };
    }
    return { heard, effect: effect("allow", "", next) };
  }
}

/** The request in the form of the contract. When it has none, no hook can read it, and each one has failed. */
function readable(given: HookInput): { input: HookInput; unfit: Heard | null } {
  try {
    const input = decode("HookInput", given);
    canonicalJson(input);
    return { input, unfit: null };
  } catch (error) {
    const text = `no hook can read this request: ${codeOf(error)}: ${messageOf(error)}`;
    return { input: given, unfit: failed("invalid", text) };
  }
}

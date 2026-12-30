/**
 * Calls that a tool makes from inside its own call: those of a script, and those of a tool that was loaded later (plan
 * §7.4). Each one goes the whole way of a call of the model, has its own events in the record, and its own effects.
 */
import { performance } from "node:perf_hooks";
import type { EffectIntent } from "@harness/protocol";
import { type RunStore, type Values, withoutKeys } from "@harness/runtime";
import { codeOf, ToolError } from "../errors.ts";
import { oneLine } from "../text.ts";
import type { InsideOptions, Outcome, Tool } from "../tool.ts";
import type { Pipeline } from "./pipeline.ts";
import { progressIn } from "./progress.ts";
import { Turns } from "./turns.ts";

/** What this package writes into the record of the run. */
export type RunRecord = Pick<RunStore, "append" | "dispatch" | "settle" | "withoutKeys">;

export interface InsideLimits {
  /** In one call of the model. */
  readonly calls: number;
  /** Calls that only read, at the same time. */
  readonly width: number;
}

export interface InsideDeps {
  readonly pipeline: Pipeline;
  readonly record: RunRecord;
  readonly limits: InsideLimits;
  /** The tool behind a name, or a typed error. */
  readonly find: (name: string) => Tool;
  readonly parent: { readonly turn: number; readonly callId: string };
  readonly signal: AbortSignal;
}

const MAX_SUMMARY = 500;
/** What the record says of an effect. Only what may have happened makes the run wait for a look. */
const SETTLED = { done: "confirmed", none: "not_applied", unknown: "unknown" } as const;
/** After the first refused call a script can still give back what it has. One that goes on calling is ended. */
const CALLS_AFTER_LIMIT = 20;

export class InsideCalls {
  readonly #deps: InsideDeps;
  readonly #turns: Turns;
  readonly #stop = new AbortController();
  readonly #open = new Set<Promise<unknown>>();
  #count = 0;
  #isFlooded = false;
  #broken: Outcome | null = null;
  #recordFailure: { readonly error: unknown } | null = null;

  constructor(deps: InsideDeps) {
    this.#deps = deps;
    this.#turns = new Turns(deps.limits.width);
  }

  /** Aborted when nothing more may happen inside this call. */
  get stopped(): AbortSignal {
    return this.#stop.signal;
  }

  /**
   * The first change whose outcome is not certain. The record then allows no further change until the runtime has looked, so
   * the call around it ends there.
   */
  get broken(): Outcome | null {
    return this.#broken;
  }

  /** Why the record could not be written. Then nobody may say anything about these calls, and the run stops. */
  get recordFailure(): { readonly error: unknown } | null {
    return this.#recordFailure;
  }

  /** It went on calling long after its last allowed call, so it was ended. */
  get isFlooded(): boolean {
    return this.#isFlooded;
  }

  /** Waits for every call that was begun, also for one whose answer nobody took. */
  async settled(): Promise<void> {
    while (this.#open.size > 0) await Promise.allSettled([...this.#open]);
  }

  /** Throws a refusal. A call that ran and failed is an outcome. */
  call(name: string, values: unknown, options: InsideOptions): Promise<Outcome> {
    const work = this.#call(name, values, options);
    this.#open.add(work);
    const done = () => this.#open.delete(work);
    work.then(done, done);
    return work;
  }

  async #call(name: string, values: unknown, options: InsideOptions): Promise<Outcome> {
    const { limits, find, signal } = this.#deps;
    this.#count += 1;
    const number = this.#count;
    if (number > limits.calls) {
      if (number > limits.calls + CALLS_AFTER_LIMIT) {
        this.#isFlooded = true;
        this.#stop.abort();
      }
      throw tooManyCalls(limits.calls);
    }
    const own = options.signal === undefined ? [] : [options.signal];
    const both = AbortSignal.any([signal, this.#stop.signal, ...own]);
    const began = performance.now();
    let tool: Tool;
    try {
      tool = find(name);
    } catch (error) {
      await this.#ended(number, name, began, {
        ok: false,
        code: codeOf(error, "ERR_TOOL_UNKNOWN"),
      });
      throw error;
    }
    return this.#turns.run(tool.changes, async () => {
      try {
        const outcome = await this.#perform(number, tool, values, options.reader, both);
        await this.#ended(number, name, began, outcome);
        return outcome;
      } catch (error) {
        // Only refusals come here: `act` turns every failure into an outcome. A failure of the record ends the whole call.
        if (error instanceof ToolError)
          await this.#ended(number, name, began, { ok: false, code: error.code });
        else {
          this.#recordFailure ??= { error };
          this.#stop.abort();
        }
        throw error;
      }
    });
  }

  async #perform(
    number: number,
    tool: Tool,
    values: unknown,
    reader: InsideOptions["reader"],
    signal: AbortSignal,
  ): Promise<Outcome> {
    const { pipeline, record, parent } = this.#deps;
    mayGoOn(signal);
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      const text = `${tool.name}: the arguments must be one object`;
      throw new ToolError("ERR_TOOL_ARGUMENTS", text, "none");
    }
    const prepared = await pipeline.prepare(tool, values as Values, reader, signal, parent.callId);
    const decision = await pipeline.judge(prepared, signal);
    if (!decision.allow) throw new ToolError(decision.code, `Not run. ${decision.reason}`, "none");
    mayGoOn(signal);
    const inner: typeof this.call = () => {
      throw new ToolError("ERR_TOOL_HOST", "a tool inside a call cannot call others", "none");
    };
    const which = { turn: parent.turn, parent: parent.callId, inside: number };
    const far = progressIn(record, which, tool.name);
    if (!tool.changes) return pipeline.act(prepared, signal, inner, { far });
    // A tool that can change something and does not say what still leaves a trace.
    const unnamed: EffectIntent = { kind: "tool_call", target: tool.name };
    const { effects } = prepared.action;
    const { effectIds } = await record.append({
      type: "status",
      payload: {
        phase: "inside_call",
        turn: parent.turn,
        parent: parent.callId,
        inside: number,
        tool: tool.name,
        tool_class: tool.toolClass,
        summary: oneLine(await withoutKeys(record, prepared.action.summary), MAX_SUMMARY),
      },
      effects: effects.length === 0 ? [unnamed] : effects,
    });
    for (const id of effectIds) await record.dispatch(id);
    const outcome = await pipeline.act(prepared, signal, inner, { far });
    const fate = outcome.effect ?? (outcome.ok ? "done" : "unknown");
    for (const id of effectIds) await record.settle(id, SETTLED[fate]);
    if (fate === "unknown") {
      this.#broken ??= outcome;
      this.#stop.abort();
    }
    return outcome;
  }

  /** Every call leaves an event, also one that was refused. */
  async #ended(
    number: number,
    tool: string,
    began: number,
    outcome: Pick<Outcome, "ok" | "code">,
  ): Promise<void> {
    const { record, parent } = this.#deps;
    await record.append({
      type: "status",
      payload: {
        phase: "inside_result",
        turn: parent.turn,
        parent: parent.callId,
        inside: number,
        tool: oneLine(tool, 128),
        ok: outcome.ok,
        ...(outcome.ok ? {} : { code: outcome.code ?? "ERR_TOOL_FAILED" }),
        ms: Math.round(performance.now() - began),
      },
    });
  }
}

export function tooManyCalls(limit: number): ToolError {
  const text = `more than ${limit} calls from inside one call. Ask for more at once instead.`;
  return new ToolError("ERR_CALLS_TOO_MANY", text, "none");
}

function mayGoOn(signal: AbortSignal): void {
  if (signal.aborted)
    throw new ToolError("ERR_TOOL_STOPPED", "it was stopped before it began", "none");
}

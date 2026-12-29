/**
 * The calls of one answer: plan, gate, record, run, settle, result (plan 7.1 steps 4 and 5, H1). A change follows one
 * path, and there is no point on it where a cancel or a crash leaves a change that the record does not know of.
 */
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentTool, AgentToolResult } from "@harness/pi-agent";
import type { EffectIntent } from "@harness/protocol";
import { type CheckedAnswer, type CheckedCall, correctionFor } from "../checks/answer.ts";
import { codeOf, messageOf } from "../errors.ts";
import type { EndSpan, RunTrace } from "../trace/trace.ts";
import type { RunControl } from "./control.ts";
import { allKnown, closeUndone, fateLines, type Looker, lookAtOpenEffects } from "./effects.ts";
import { NOT_STOPPED, withGrace } from "./grace.ts";
import type { ToolResultNote } from "./journal.ts";
import { withoutKeys } from "./keyless.ts";
import { CallOrder } from "./order.ts";
import { shorten } from "./output.ts";
import { kept } from "./pictures.ts";
import type {
  GateDecision,
  Inbox,
  PlannedCall,
  TaskContract,
  ToolCall,
  ToolGate,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
} from "./ports.ts";
import {
  callKey,
  DO_SOMETHING_ELSE,
  failureKey,
  MAX_IDENTICAL_FAILURES,
  type Repeats,
  refusedCallKey,
} from "./repeats.ts";

export interface ToolRunnerOptions extends Looker {
  readonly contract: TaskContract;
  readonly tools: readonly ToolSpec[];
  readonly gate: ToolGate;
  readonly control: RunControl;
  readonly repeats: Repeats;
  /** Hears the code of each result in the order of the record, and null for a call that has worked. */
  readonly counts: (code: string | null, turn: number) => void;
  readonly maxOutputBytes: number;
  readonly width: number;
  readonly inbox?: Inbox;
  /** The trace of the run (plan §15). Without it no tool call writes a span. */
  readonly trace?: RunTrace;
}

interface Job {
  readonly index: number;
  readonly checked: CheckedCall;
  readonly tool: ToolSpec;
}

interface Batch {
  readonly turn: number;
  readonly checked: CheckedAnswer;
  /** The IDs as the conversation has them, in the order of the calls. */
  readonly ids: readonly string[];
  readonly order: CallOrder;
  /** What was written down for each call that has a result, by the ID of the call. */
  readonly recorded: Map<string, ToolResultMessage>;
}

const MOST_WHY = 500;
const NOT_RUN = "Not run, because the run has ended.";
const HELD: ToolOutcome = {
  ok: false,
  code: "ERR_HELD_FOR_MESSAGE",
  text: "Not run: the user has written meanwhile. Read the message first, then decide whether this call is still right.",
};

export class ToolRunner {
  readonly #options: ToolRunnerOptions;
  readonly #byName: ReadonlyMap<string, ToolSpec>;
  #batch: Batch | null = null;
  /** Calls that may be changing something right now. */
  #changing = 0;

  constructor(options: ToolRunnerOptions) {
    this.#options = options;
    this.#byName = new Map(options.tools.map((tool) => [tool.name, tool]));
  }

  get isChanging(): boolean {
    return this.#changing > 0;
  }

  /** The tools as the vendored loop calls them. All of them are "parallel": the order is kept by `CallOrder`. */
  forLoop(): AgentTool[] {
    return this.#options.tools.map((tool) => ({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      executionMode: "parallel",
      execute: (callId) => this.#execute(callId),
    }));
  }

  begin(turn: number, message: AssistantMessage, checked: CheckedAnswer): void {
    const ids = message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
    const changes = checked.calls.map((call) => this.#byName.get(call.name)?.changes ?? true);
    const order = new CallOrder(changes, this.#options.width);
    this.#batch = { turn, checked, ids, order, recorded: new Map() };
  }

  /** Null when the calls of the answer may run. Otherwise the text for each of them, and none runs. */
  refusal(): ((callId: string) => string) | null {
    const batch = this.#current();
    const { defect, calls } = batch.checked;
    if (defect === null) return null;
    const texts = new Map<string, string>();
    for (const [index, id] of batch.ids.entries()) {
      const call = calls[index];
      let text = correctionFor(call, defect);
      if (call !== undefined && call.defect !== null) {
        const key = refusedCallKey(call);
        text = this.#counted(key, failureKey(key, call.defect.code, ""), batch.turn, text);
      }
      texts.set(id, text);
    }
    return (callId) => texts.get(callId) ?? correctionFor(undefined, defect);
  }

  /**
   * Records a result that the loop made itself: of a refused call, or of one that a cancel kept from running. Gives the result as it was
   * written down. The loop makes a message of its own for a call that ran, with another time in it.
   */
  async recordUnrun(message: ToolResultMessage): Promise<ToolResultMessage> {
    const batch = this.#current();
    const written = batch.recorded.get(message.toolCallId);
    if (written !== undefined) return written;
    const index = batch.ids.indexOf(message.toolCallId);
    const call = batch.checked.calls[index];
    // A call that is right in itself is not told by the mistake of another one.
    const why = batch.checked.defect === null ? "ERR_RUN_STOPPED" : "ERR_ANSWER_REFUSED";
    const code = call?.defect?.code ?? why;
    const key = call === undefined ? callKey(message.toolName, "") : refusedCallKey(call);
    const own = call?.defect ?? null;
    batch.recorded.set(message.toolCallId, message);
    await this.#options.journal.result(message, {
      turn: batch.turn,
      index,
      ok: false,
      code,
      callKey: key,
      ...(own === null ? {} : { failureKey: failureKey(key, own.code, "") }),
    });
    this.#options.counts(code, batch.turn);
    return message;
  }

  #current(): Batch {
    if (this.#batch === null) throw new TypeError("no answer has been checked yet");
    return this.#batch;
  }

  async #execute(callId: string): Promise<AgentToolResult> {
    const batch = this.#current();
    const index = batch.ids.indexOf(callId);
    const checked = batch.checked.calls[index];
    const tool = checked === undefined ? undefined : this.#byName.get(checked.name);
    if (checked === undefined || tool === undefined)
      throw new TypeError("this call was not checked");
    return batch.order.run(index, async () => {
      const { control } = this.#options;
      if (control.stop !== null) return resultOf(NOT_RUN, true);
      const end = this.#options.trace?.tool(batch.turn, callId, {
        tool_name: tool.name,
        scope: tool.toolClass,
      });
      try {
        const held = tool.changes && (await this.#mustReadFirst());
        const outcome = held ? HELD : await this.#perform(batch, { index, checked, tool });
        if (outcome === null) {
          end?.({}, "UNSET");
          return resultOf(NOT_RUN, true);
        }
        return await this.#record(batch, callId, { index, checked, tool }, outcome, end);
      } catch (error) {
        end?.({}, "ERROR");
        // Failures of tools and of the gate are results. What comes here is a failure of the record.
        control.broken(error);
        return resultOf(NOT_RUN, true);
      }
    });
  }

  /** Words of the user come after the call that runs now. So a change that has not begun does not begin before them. */
  async #mustReadFirst(): Promise<boolean> {
    const waiting = (await this.#options.inbox?.()) ?? [];
    return waiting.some(({ holds }) => holds);
  }

  /** Null when the run ended before the call began. */
  async #perform({ turn, checked: answer }: Batch, job: Job): Promise<ToolOutcome | null> {
    const { contract, control, gate, host } = this.#options;
    const { checked, tool } = job;
    const callOf = ({ id, name, values }: Job["checked"]): ToolCall[] => {
      const its = this.#byName.get(name);
      return its === undefined ? [] : [{ contract, turn, callId: id, tool: its, values }];
    };
    const call: ToolCall = { contract, turn, callId: checked.id, tool, values: checked.values };
    let plan: ToolPlan;
    try {
      plan = await withGrace((signal) => host.plan(call, signal), control.signal, this.#options);
    } catch (error) {
      return control.stop === null
        ? failure(codeOf(error, "ERR_TOOL_PLAN"), messageOf(error))
        : null;
    }
    if (!tool.changes && plan.effects.length > 0) {
      return failure(
        "ERR_TOOL_HOST",
        "A tool that only reads has planned a change. It was not run.",
      );
    }
    // A tool that can change something and does not say what still leaves a trace.
    const unnamed: EffectIntent = { kind: "tool_call", target: tool.name };
    const effects = tool.changes && plan.effects.length === 0 ? [unnamed] : plan.effects;
    const later = answer.calls.slice(job.index + 1).flatMap(callOf);
    const planned: PlannedCall = { ...call, plan: { ...plan, effects }, later };
    let decision: GateDecision;
    try {
      decision = await withGrace(
        (signal) => gate.check(planned, signal),
        control.signal,
        this.#options,
      );
    } catch (error) {
      decision = {
        allow: false,
        code: codeOf(error, "ERR_GATE"),
        reason: "The permission check failed.",
      };
    }
    if (control.stop !== null) return null;
    if (!decision.allow) return failure(decision.code, `Not run. ${decision.reason}`);
    return this.#act(job, planned);
  }

  async #act(job: Job, call: PlannedCall): Promise<ToolOutcome | null> {
    const { control, journal, store } = this.#options;
    const { effectIds } = await journal.event({
      type: "tool_start",
      payload: {
        turn: call.turn,
        call: job.index,
        call_id: call.callId,
        tool: call.tool.name,
        tool_class: call.tool.toolClass,
        summary: [...(await withoutKeys(store, call.plan.summary))].slice(0, 2_000).join(""),
      },
      ...(call.plan.effects.length === 0 ? {} : { effects: call.plan.effects }),
    });
    for (const effectId of effectIds) {
      if (control.stop === null) await store.dispatch(effectId);
    }
    // The last point before the world changes. A run that ended during these writes does not begin the call.
    if (control.stop !== null) {
      await closeUndone(this.#options, effectIds);
      return null;
    }
    const outcome = await this.#run(call);
    if (effectIds.length === 0) return outcome;
    const fate = outcome.effect ?? (outcome.ok ? "done" : "unknown");
    if (fate === "none") {
      await closeUndone(this.#options, effectIds);
      return outcome;
    }
    for (const id of effectIds) await store.settle(id, fate === "done" ? "confirmed" : "unknown");
    return fate === "unknown" ? this.#lookAfter(outcome) : outcome;
  }

  /** The tool itself. Without an outcome nobody knows what a change did, so its effects are then unknown. */
  async #run(call: PlannedCall): Promise<ToolOutcome> {
    const { control, host } = this.#options;
    const changes = call.tool.changes ? 1 : 0;
    this.#changing += changes;
    try {
      return await withGrace((signal) => host.run(call, signal), control.signal, this.#options);
    } catch (error) {
      return failure(codeOf(error, "ERR_TOOL_FAILED"), messageOf(error));
    } finally {
      this.#changing -= changes;
    }
  }

  async #lookAfter(outcome: ToolOutcome): Promise<ToolOutcome> {
    const fates = await lookAtOpenEffects(this.#options, outcome.code === NOT_STOPPED);
    if (!allKnown(fates)) this.#options.control.end("failed", "effect_unknown");
    const lead = "It was not certain what this call changed, so the runtime looked:";
    return { ...outcome, text: `${outcome.text}\n${lead}\n${fateLines(fates)}` };
  }

  async #record(
    batch: Batch,
    callId: string,
    job: Job,
    outcome: ToolOutcome,
    end?: EndSpan,
  ): Promise<AgentToolResult> {
    const { counts, journal, maxOutputBytes, repeats, store } = this.#options;
    // A lone half of a surrogate pair is no text, and no provider takes it.
    const whole = await withoutKeys(store, outcome.text.toWellFormed());
    const long = Buffer.byteLength(whole) > maxOutputBytes;
    const output = long ? await store.keep(whole) : undefined;
    let text = shorten(whole, maxOutputBytes, output ?? []).text;
    const key = callKey(job.tool.name, job.checked.values);
    const code = (outcome.code ?? "ERR_TOOL_FAILED").toWellFormed();
    // A call that waited for the user did not fail, and the model may make it again.
    const failed = outcome.ok || outcome === HELD ? null : failureKey(key, code, whole);
    if (outcome === HELD) text = `${code}: ${text}`;
    else if (failed === null) repeats.worked(key);
    else text = this.#counted(key, failed, batch.turn, `${code}: ${text}`);
    const note: ToolResultNote = {
      turn: batch.turn,
      index: job.index,
      ok: outcome.ok,
      ...(outcome.ok ? {} : { code }),
      ...(outcome.ok || outcome.tellsPerson === undefined
        ? {}
        : { why: inOneLine(outcome.tellsPerson === true ? whole : outcome.tellsPerson) }),
      ...(output === undefined ? {} : { output }),
      callKey: outcome === HELD ? "" : key,
      ...(failed === null ? {} : { failureKey: failed }),
    };
    const message: ToolResultMessage = {
      role: "toolResult",
      toolCallId: callId,
      toolName: job.tool.name,
      content: [{ type: "text", text }],
      isError: !outcome.ok,
      timestamp: this.#options.clock.now(),
      ...(await kept(outcome.pictures, (content) => store.keep(content))),
    };
    batch.recorded.set(callId, message);
    await journal.result(message, note);
    counts(outcome.ok ? null : code, batch.turn);
    const { sandboxed, exitCode, outputBytes, handle } = outcome.facts ?? {};
    end?.(
      {
        sandboxed: sandboxed ?? null,
        exit_code: exitCode ?? null,
        // Whoever made the output shorter before it came here has said how long it was, and where all of it is.
        output_bytes: outputBytes ?? Buffer.byteLength(whole),
        compressed_bytes: Buffer.byteLength(text),
        evidence_handle: handle ?? output?.[0] ?? null,
        failure_code: outcome.ok ? null : code,
      },
      outcome.ok ? "OK" : "ERROR",
    );
    return resultOf(text, !outcome.ok);
  }

  /** Counts a failure. The second time the model is told to do something else, and the third time the run ends. */
  #counted(key: string, failed: string, turn: number, text: string): string {
    const times = this.#options.repeats.failed(key, failed, turn);
    if (times >= MAX_IDENTICAL_FAILURES) this.#options.control.end("failed", "repeated_failure");
    return times > 1 ? `${text}\n${DO_SOMETHING_ELSE}` : text;
  }
}

/** For the person. The model gets the whole text. */
const inOneLine = (text: string): string =>
  [...text.replace(/\s+/gu, " ").trim()].slice(0, MOST_WHY).join("");

function failure(code: string, text: string): ToolOutcome {
  return { ok: false, code, text };
}

function resultOf(text: string, isError: boolean): AgentToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError };
}

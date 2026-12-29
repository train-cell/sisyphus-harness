/**
 * The one way of every call, of the model and of a script (plan §7.4, H4): the schema, the hooks, the kernel, what the call
 * would do, the kernel again right before it, the work itself within its limits, and the result without credentials.
 */

import { problems, type Schema } from "@harness/protocol";
import { type Clock, systemClock, type TaskContract, type Values } from "@harness/runtime";
import { codeOf, type Fate, messageOf, ToolError } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { oneLine, shortened } from "../text.ts";
import {
  type ActContext,
  type Action,
  type ActionRequest,
  type CallContext,
  limitsOf,
  type Outcome,
  type Tool,
} from "../tool.ts";
import type { Approver, Question } from "./approver.ts";
import {
  type Asked,
  askSomebody,
  type Decision,
  denied,
  no,
  type OpenQuestion,
  questionOf,
  type Refusal,
  rulesChanged,
} from "./ask.ts";
import { type FilesYes, questionsOf } from "./file-asks.ts";
import { askHooks, hookInput, type ToolHooks } from "./hooks.ts";
import { PrintedLines } from "./printed.ts";
import { Pace, type Progress } from "./progress.ts";
import { byForm, type Redact, redactValue } from "./redact.ts";

export interface PipelineOptions {
  readonly contract: TaskContract;
  readonly kernel: KernelAccess;
  readonly hooks?: ToolHooks;
  readonly approver?: Approver;
  /** Takes out more than what has the form of a credential. */
  readonly redact?: Redact;
  readonly clock?: Clock;
  /** How long a tool may still need after it was told to stop. */
  readonly graceMs?: number;
  /** Hears which files a call was about, after it has worked: also a call that a script made. */
  readonly onFiles?: (paths: readonly string[]) => void;
}

/** The code of a call that goes on somewhere, and nobody waits for it. The runtime knows it by this name. */
const NOT_STOPPED = "ERR_NOT_STOPPED";
const DEFAULT_GRACE_MS = 4_000;
/** Of the words about how far a call is. */
const MOST_WORDS = 160;

/** Who looks on while a call works. */
export interface Hearing {
  readonly says?: (lines: string) => void;
  readonly far?: (now: Progress) => Promise<void>;
}

/** Tools that ask the kernel for nothing here: they only call other tools through this same way, or the kernel judges their one call itself. */
const RIGHTLESS = new WeakSet<Tool>();

/**
 * For a tool that asks nothing of its own: the two tools of this package that call others, a tool of a grown tool pack, whose every call the
 * kernel judges itself (`trust.run_part`, D51), and `schedule`, whose one call the kernel judges too (`cron.propose`). Such a tool may give no
 * ask; any other tool that gives none is refused.
 */
export function withoutRights(tool: Tool): Tool {
  RIGHTLESS.add(tool);
  return tool;
}

/** The same tool with something around its `prepare`. It needs what the first one needs, also when that is nothing. */
export function withPrepare(tool: Tool, prepare: Tool["prepare"]): Tool {
  const copy = { ...tool, prepare };
  return RIGHTLESS.has(tool) ? withoutRights(copy) : copy;
}

/** A call on its way. It can begin once, and only after a yes. */
export class Prepared {
  readonly tool: Tool;
  /** The call that this is for, so that the spans of its hooks hang below it. */
  readonly callId: string | undefined;
  readonly values: Values;
  readonly action: Action;
  readonly asks: readonly ActionRequest[];
  readonly context: Omit<CallContext, "signal">;
  /** Why a hook wants somebody to be asked. */
  readonly hookAsk: string | null;
  readonly changedByHook: boolean;
  approvalId: string | undefined;
  /** The yeses to its files. They are used right before it acts. */
  files: readonly FilesYes[] = [];
  state: "waiting" | "allowed" | "over" = "waiting";

  constructor(
    given: Pick<
      Prepared,
      "tool" | "values" | "action" | "asks" | "context" | "hookAsk" | "changedByHook"
    > & { readonly callId: string | undefined },
  ) {
    this.tool = given.tool;
    this.callId = given.callId;
    this.values = given.values;
    this.action = given.action;
    this.asks = given.asks;
    this.context = given.context;
    this.hookAsk = given.hookAsk;
    this.changedByHook = given.changedByHook;
  }
}

export class Pipeline {
  readonly #options: PipelineOptions;
  readonly #clock: Clock;
  readonly #graceMs: number;

  constructor(options: PipelineOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  }

  /** Everything up to the point before a change. It throws a refusal, and then nothing has happened. */
  async prepare(
    tool: Tool,
    given: Values,
    reader: CallContext["reader"],
    signal: AbortSignal,
    callId?: string,
  ): Promise<Prepared> {
    const { contract, hooks, kernel } = this.#options;
    mustFit(tool, given);
    const input = hookInput("PreToolUse", contract, tool, given);
    const { values, changed, ask } = await askHooks(hooks, input, given, signal, callId);
    if (changed) mustFit(tool, values);
    const context: CallContext = { contract, reader, signal };
    const asks = await tool.asks(values, context);
    if (asks.length === 0 && !RIGHTLESS.has(tool)) {
      const text = `the tool ${tool.name} does not say what it needs, so nobody can allow it`;
      throw new ToolError("ERR_TOOL_INVALID", text, "none");
    }
    // Nothing is read for a call that the rules refuse, so that its error tells nothing about the place either.
    for (const request of asks) {
      const answer = await kernel.check(request, signal);
      if (answer.verdict === "deny") {
        const { code, reason } = denied(answer);
        throw new ToolError(code, reason, "none");
      }
    }
    const planned = await tool.prepare(values, context, asks);
    // This line goes into the record and to whoever is asked.
    const action: Action = {
      summary: this.#redact(planned.summary),
      effects: planned.effects,
      ...(planned.wallMs === undefined ? {} : { wallMs: planned.wallMs }),
      ...(planned.background === true ? { background: true } : {}),
      ...(planned.isAwaited === true ? { isAwaited: true } : {}),
      ...(planned.named === undefined ? {} : { named: planned.named }),
      ...(planned.told === undefined ? {} : { told: planned.told }),
      run: (acting) => planned.run(acting),
    };
    if (!tool.changes && action.effects.length > 0) {
      const text = `the tool ${tool.name} says that it only reads and has planned a change`;
      throw new ToolError("ERR_TOOL_INVALID", text, "none");
    }
    return new Prepared({
      tool,
      callId,
      values,
      action,
      asks,
      context: { contract, reader },
      hookAsk: ask,
      changedByHook: changed,
    });
  }

  /** Whether the rules and the hooks would let this call begin as it is, without a question to anybody. Nothing is done. */
  async isOpen(tool: Tool, values: Values, signal: AbortSignal): Promise<boolean> {
    const { contract, hooks, kernel } = this.#options;
    try {
      for (const request of await tool.asks(values, { contract, reader: "model", signal }))
        if ((await kernel.check(request, signal)).verdict !== "allow") return false;
      const input = hookInput("PreToolUse", contract, tool, values);
      const { changed, ask } = await askHooks(hooks, input, values, signal);
      return !changed && ask === null;
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return false;
    }
  }

  /**
   * What a later call of the same answer would ask at its turn, or null when that is not one question about one thing. Nothing is done and nobody is
   * asked. With hooks of the person it is always null: they look at each call right before it, and not earlier.
   */
  async foresee(
    tool: Tool,
    given: Values,
    call: string,
    signal: AbortSignal,
  ): Promise<Question | null> {
    if (this.#options.hooks !== undefined) return null;
    try {
      const prepared = await this.prepare(tool, given, "model", signal);
      const open = await this.#openIn(prepared, signal);
      const [only, second] = "allow" in open ? [] : this.#questionsIn(prepared, open);
      if (only === undefined || second !== undefined) return null;
      return questionOf(this.#options.contract, { ...only, call }, tool.toolClass !== "mcp");
    } catch (error) {
      // It fails at its turn too, or a call before it makes it right.
      if (!(error instanceof ToolError)) throw error;
      return null;
    }
  }

  /** What the rules leave to somebody, or their no. */
  async #openIn(prepared: Prepared, signal: AbortSignal): Promise<Asked[] | Refusal> {
    const open: Asked[] = [];
    for (const request of prepared.asks) {
      const answer = await this.#options.kernel.check(request, signal);
      if (answer.verdict === "deny") return denied(answer);
      if (answer.verdict === "ask") open.push({ request, answer });
    }
    if (prepared.hookAsk !== null && open.length === 0) open.push({ request: null, answer: null });
    return open;
  }

  #questionsIn({ hookAsk, tool, action, asks }: Prepared, open: readonly Asked[]) {
    const { summary, wallMs, background, told } = action;
    const about = { tool: tool.name, summary, hookAsk, wallMs, background };
    return questionsOf(tool.name, asks, open, told).map((one) => ({ ...about, ...one }));
  }

  /** The last word, right before the call. `call` and `alike`: see `Question`. */
  async judge(
    prepared: Prepared,
    signal: AbortSignal,
    around: Pick<OpenQuestion, "call" | "alike"> = {},
  ): Promise<Decision> {
    if (prepared.state !== "waiting") return no("ERR_TOOL_HOST", "this call was judged before");
    prepared.state = "over";
    const open = await this.#openIn(prepared, signal);
    if ("allow" in open) return open;
    const { tool } = prepared;
    const yeses: FilesYes[] = [];
    const questions = this.#questionsIn(prepared, open);
    for (const question of questions) {
      const { request, files } = question;
      // A call with two questions has the answer to none of them for another call.
      const about = { ...question, ...(questions.length === 1 ? around : {}) };
      const decision = await askSomebody(this.#options, about, tool.toolClass !== "mcp", signal);
      if (!decision.allow) return decision;
      const { approvalId } = decision;
      if (approvalId === undefined) continue;
      if (files === undefined || request === null) prepared.approvalId = approvalId;
      else yeses.push({ request, approvalId, change: files.change });
    }
    if (open.length > 0) {
      const changed = await rulesChanged(this.#options.kernel, prepared.asks, open, signal);
      if (changed !== null) return changed;
      // Somebody can have written a rule while the question stood there, also with their answer to it. What a rule allows needs no approval, and the
      // kernel takes none for it.
      if (prepared.approvalId !== undefined && (await this.#isAllowed(prepared.asks, signal)))
        prepared.approvalId = undefined;
      const files: FilesYes[] = [];
      for (const yes of yeses) if (!(await this.#isAllowed([yes.request], signal))) files.push(yes);
      prepared.files = files;
    }
    prepared.state = "allowed";
    return { allow: true };
  }

  async #isAllowed(requests: readonly ActionRequest[], signal: AbortSignal): Promise<boolean> {
    for (const request of requests)
      if ((await this.#options.kernel.check(request, signal)).verdict !== "allow") return false;
    return true;
  }

  /** The work, within its time. It never throws: a failure is an outcome, and it says what became of a change. */
  async act(
    prepared: Prepared,
    signal: AbortSignal,
    inside: ActContext["inside"],
    { says, far }: Hearing = {},
  ): Promise<Outcome> {
    const { tool, action, context } = prepared;
    if (prepared.state !== "allowed") {
      const text = "nobody has allowed this call, so it did not run";
      return { ok: false, code: "ERR_TOOL_HOST", text, effect: "none" };
    }
    prepared.state = "over";
    const limits = limitsOf(tool);
    const limit = new AbortController();
    const stopTimer = this.#clock.after(limits.timeoutMs, () => limit.abort());
    const both = AbortSignal.any([signal, limit.signal]);
    let outcome: Outcome;
    // Nobody can take a credential out of a half of one, so only whole lines go out.
    const printed = says && new PrintedLines((lines) => says(this.#redact(lines)));
    const pace = far && new Pace(this.#clock, (now) => far(this.#oneWord(now)));
    try {
      // What the person has seen has to be what is there now. A refusal here has changed nothing.
      for (const yes of prepared.files) await this.#options.kernel.useFiles(yes);
      const work = action.run({
        ...context,
        signal: both,
        inside,
        ...(printed === undefined ? {} : { says: (text: string) => printed.add(text) }),
        ...(pace === undefined ? {} : { far: (now: Progress) => pace.hear(now) }),
        ...(prepared.approvalId === undefined ? {} : { approvalId: prepared.approvalId }),
      });
      outcome = await this.#within(work, both);
      printed?.end();
    } catch (error) {
      outcome = failureOf(tool, error);
    } finally {
      stopTimer();
      await pace?.end();
    }
    const isLate = limit.signal.aborted && !outcome.ok && outcome.code !== NOT_STOPPED;
    if (isLate) {
      const text = `It was stopped after ${limits.timeoutMs / 1_000} seconds. ${outcome.text}`;
      outcome = { ...outcome, code: "ERR_TOOL_TIMEOUT", text };
    }
    const clean = this.#clean(outcome, limits.maxOutputBytes, prepared.changedByHook);
    await this.#tellHooks(prepared, clean, signal);
    if (clean.ok) this.#options.onFiles?.(prepared.asks.flatMap(({ paths }) => paths ?? []));
    return clean;
  }

  /** After the signal the work has a short time. What still goes on then may change something later. */
  async #within(work: Promise<Outcome>, signal: AbortSignal): Promise<Outcome> {
    const late = Promise.withResolvers<never>();
    let stopTimer: (() => void) | undefined;
    const onAbort = () => {
      stopTimer = this.#clock.after(this.#graceMs, () => {
        late.reject(new ToolError(NOT_STOPPED, "It did not stop in time."));
      });
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([work, late.promise]);
    } finally {
      stopTimer?.();
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** In one short line, without credentials. */
  #oneWord({ text, ...now }: Progress): Progress {
    const words = text === undefined ? "" : oneLine(this.#redact(text), MOST_WORDS);
    return words === "" ? now : { ...now, text: words };
  }

  readonly #redact: Redact = (text) => {
    const more = this.#options.redact;
    return more === undefined ? byForm(text) : more(byForm(text));
  };

  #clean(outcome: Outcome, maxBytes: number, changedByHook: boolean): Outcome {
    const text = shortened(this.#redact(outcome.text), maxBytes, "They were not kept.");
    const note = changedByHook ? "[a hook has changed the arguments of this call]\n" : "";
    const { value, ...rest } = outcome;
    if (value === undefined) return { ...rest, text: note + text };
    const clean = redactValue(value, this.#redact);
    if (Buffer.byteLength(JSON.stringify(clean)) > maxBytes) {
      const why = "the result is larger than a script may get. Ask for less at once.";
      return { ok: false, code: "ERR_OUTPUT_LIMIT", text: why, effect: outcome.effect ?? "done" };
    }
    return { ...rest, text: note + text, value: clean };
  }

  async #tellHooks(prepared: Prepared, outcome: Outcome, signal: AbortSignal): Promise<void> {
    const { hooks, contract } = this.#options;
    if (hooks?.after === undefined) return;
    const input = hookInput("PostToolUse", contract, prepared.tool, prepared.values);
    // A hook gets words. The name of a picture stands in them.
    const { pictures: _seen, ...told } = outcome;
    try {
      // Copies, because these hooks may keep and change what they get.
      await hooks.after(structuredClone(input), structuredClone(told), signal, prepared.callId);
    } catch {
      // intentionally ignored: these hooks only look (plan H5), and `packages/hooks` writes down which one failed
    }
  }
}

function mustFit(tool: Tool, values: Values): void {
  const size = Buffer.byteLength(JSON.stringify(values));
  const { maxArgumentBytes } = limitsOf(tool);
  if (size > maxArgumentBytes) {
    const text = `the arguments have ${size} bytes, more than ${maxArgumentBytes}. Send less at once.`;
    throw new ToolError("ERR_TOOL_ARGUMENTS", text, "none");
  }
  const found = problems(tool.parameters as Schema, values);
  if (found.length === 0) return;
  const help = tool.explains?.(values) ?? "";
  const text = `${tool.name}: ${found.join("; ")}${help === "" ? "" : `: ${help}`}`;
  throw new ToolError("ERR_TOOL_ARGUMENTS", text, "none");
}

export function failureOf(tool: Tool, error: unknown): Outcome {
  const own = error instanceof ToolError ? error.effect : undefined;
  const effect: Fate = own ?? (tool.changes ? "unknown" : "none");
  return { ok: false, code: codeOf(error, "ERR_TOOL_FAILED"), text: messageOf(error), effect };
}

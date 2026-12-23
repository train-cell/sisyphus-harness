/**
 * The one way of every call, of the model and of a script (plan §7.4, H4): the schema, the hooks, the kernel, what the call
 * would do, the kernel again right before it, the work itself within its limits, and the result without credentials.
 */
import { type Clock, systemClock, type TaskContract, type Values } from "@harness/runtime";
import { codeOf, type Fate, messageOf, ToolError } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { problems, type Schema } from "../schema/check.ts";
import { shortened } from "../text.ts";
import {
  type ActContext,
  type Action,
  type ActionRequest,
  type CallContext,
  limitsOf,
  type Outcome,
  type Tool,
} from "../tool.ts";
import type { Approver, PermissionAnswer } from "./approver.ts";
import { askHooks, hookInput, type ToolHooks } from "./hooks.ts";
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
}

/** The code of a call that goes on somewhere, and nobody waits for it. The runtime knows it by this name. */
const NOT_STOPPED = "ERR_NOT_STOPPED";
const DEFAULT_GRACE_MS = 4_000;

/** Tools that ask the kernel for nothing, because they can do nothing but call other tools through this same way. */
const RIGHTLESS = new WeakSet<Tool>();

/** Only for the two tools of this package that call others. It is not exported from the package. */
export function withoutRights(tool: Tool): Tool {
  RIGHTLESS.add(tool);
  return tool;
}

export type Decision =
  | { readonly allow: true }
  | { readonly allow: false; readonly code: string; readonly reason: string };

/** A call on its way. It can begin once, and only after a yes. */
export class Prepared {
  readonly tool: Tool;
  readonly values: Values;
  readonly action: Action;
  readonly asks: readonly ActionRequest[];
  readonly context: Omit<CallContext, "signal">;
  /** Why a hook wants somebody to be asked. */
  readonly hookAsk: string | null;
  readonly changedByHook: boolean;
  approvalId: string | undefined;
  state: "waiting" | "allowed" | "over" = "waiting";

  constructor(
    given: Pick<
      Prepared,
      "tool" | "values" | "action" | "asks" | "context" | "hookAsk" | "changedByHook"
    >,
  ) {
    this.tool = given.tool;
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
  ): Promise<Prepared> {
    const { contract, hooks, kernel } = this.#options;
    mustFit(tool, given);
    const input = hookInput("PreToolUse", contract, tool, given);
    const { values, changed, ask } = await askHooks(hooks, input, given, signal);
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
    const action = await tool.prepare(values, context);
    if (!tool.changes && action.effects.length > 0) {
      const text = `the tool ${tool.name} says that it only reads and has planned a change`;
      throw new ToolError("ERR_TOOL_INVALID", text, "none");
    }
    return new Prepared({
      tool,
      values,
      action,
      asks,
      context: { contract, reader },
      hookAsk: ask,
      changedByHook: changed,
    });
  }

  /** The last word, right before the call. */
  async judge(prepared: Prepared, signal: AbortSignal): Promise<Decision> {
    if (prepared.state !== "waiting") return no("ERR_TOOL_HOST", "this call was judged before");
    prepared.state = "over";
    const open: { request: ActionRequest | null; answer: PermissionAnswer | null }[] = [];
    for (const request of prepared.asks) {
      const answer = await this.#options.kernel.check(request, signal);
      if (answer.verdict === "deny") return denied(answer);
      if (answer.verdict === "ask") open.push({ request, answer });
    }
    if (prepared.hookAsk !== null && open.length === 0) open.push({ request: null, answer: null });
    for (const { request, answer } of open) {
      const decision = await this.#ask(prepared, request, answer, signal);
      if (!decision.allow) return decision;
    }
    prepared.state = "allowed";
    return { allow: true };
  }

  async #ask(
    prepared: Prepared,
    request: ActionRequest | null,
    answer: PermissionAnswer | null,
    signal: AbortSignal,
  ): Promise<Decision> {
    const reason = [prepared.hookAsk, answer?.reason].filter((why) => why != null).join("; ");
    const { approver, contract } = this.#options;
    if (approver === undefined) {
      return no("ERR_APPROVAL_REQUIRED", `somebody has to allow this first: ${reason}`);
    }
    const answeredBy = answer?.answered_by ?? "review";
    const given = await approver.ask(
      {
        contract,
        tool: prepared.tool.name,
        summary: prepared.action.summary,
        request,
        reason,
        answeredBy,
        ring: answer?.ring ?? null,
      },
      signal,
    );
    if (!given.yes) return no("ERR_APPROVAL_DENIED", `it was not allowed: ${given.reason}`);
    // A command goes to the kernel, which looks at the approval itself. What only a person may allow has to be in the
    // kernel too, because a yes that this process claims is no yes of a person.
    const needsRecord =
      request !== null && (runsInKernel(prepared.tool, request) || answeredBy === "person");
    if (!needsRecord) return { allow: true };
    if (given.approvalId === undefined || !runsInKernel(prepared.tool, request)) {
      const text = `only a person can allow this, and the kernel has no approval for it: ${reason}`;
      return no("ERR_APPROVAL_REQUIRED", text);
    }
    prepared.approvalId = given.approvalId;
    return { allow: true };
  }

  /** The work, within its time. It never throws: a failure is an outcome, and it says what became of a change. */
  async act(
    prepared: Prepared,
    signal: AbortSignal,
    inside: ActContext["inside"],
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
    try {
      const work = action.run({
        ...context,
        signal: both,
        inside,
        ...(prepared.approvalId === undefined ? {} : { approvalId: prepared.approvalId }),
      });
      outcome = await this.#within(work, both);
    } catch (error) {
      outcome = failureOf(tool, error);
    } finally {
      stopTimer();
    }
    const isLate = limit.signal.aborted && !outcome.ok && outcome.code !== NOT_STOPPED;
    if (isLate) {
      const text = `It was stopped after ${limits.timeoutMs / 1_000} seconds. ${outcome.text}`;
      outcome = { ...outcome, code: "ERR_TOOL_TIMEOUT", text };
    }
    const clean = this.#clean(outcome, limits.maxOutputBytes, prepared.changedByHook);
    await this.#tellHooks(prepared, clean, signal);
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

  #clean(outcome: Outcome, maxBytes: number, changedByHook: boolean): Outcome {
    const more = this.#options.redact;
    const redact: Redact = (text) => (more === undefined ? byForm(text) : more(byForm(text)));
    const text = shortened(redact(outcome.text), maxBytes, "They were not kept.");
    const note = changedByHook ? "[a hook has changed the arguments of this call]\n" : "";
    const { value, ...rest } = outcome;
    if (value === undefined) return { ...rest, text: note + text };
    const clean = redactValue(value, redact);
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
    try {
      await hooks.after(input, outcome, signal);
    } catch {
      // intentionally ignored: these hooks only look (plan H5), and `packages/hooks` writes down which one failed
    }
  }
}

/** Only the kernel starts a command of the harness itself. A server of a stranger is started by its own package. */
const runsInKernel = (tool: Tool, request: ActionRequest | null): boolean =>
  request?.permission === "process_exec" && tool.toolClass !== "mcp";

function mustFit(tool: Tool, values: Values): void {
  const size = Buffer.byteLength(JSON.stringify(values));
  const { maxArgumentBytes } = limitsOf(tool);
  if (size > maxArgumentBytes) {
    const text = `the arguments have ${size} bytes, more than ${maxArgumentBytes}. Send less at once.`;
    throw new ToolError("ERR_TOOL_ARGUMENTS", text, "none");
  }
  const found = problems(tool.parameters as Schema, values);
  if (found.length === 0) return;
  throw new ToolError("ERR_TOOL_ARGUMENTS", `${tool.name}: ${found.join("; ")}`, "none");
}

function denied(answer: PermissionAnswer): Extract<Decision, { allow: false }> {
  const code = answer.ring === "ring_0" ? "ERR_RING0" : "ERR_DENIED";
  return no(code, `${answer.reason} (${answer.rule_id})`);
}

const no = (code: string, reason: string): Extract<Decision, { allow: false }> => ({
  allow: false,
  code,
  reason,
});

export function failureOf(tool: Tool, error: unknown): Outcome {
  const own = error instanceof ToolError ? error.effect : undefined;
  const effect: Fate = own ?? (tool.changes ? "unknown" : "none");
  return { ok: false, code: codeOf(error, "ERR_TOOL_FAILED"), text: messageOf(error), effect };
}

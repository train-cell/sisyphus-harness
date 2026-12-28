/**
 * Hooks around the calls of tools. There are two ways in, and a run uses one of them:
 *
 * - `withHooks` puts them around any `ToolHost` and `ToolGate` of the runtime.
 * - `toolHooks` is for a host that asks its hooks itself, also for the calls that a script makes from inside another call.
 *
 * Either way the hooks speak first, and then the rules and the permissions judge the call as it is after them.
 */
import type { ContractTypes } from "@harness/protocol";
import type {
  GateDecision,
  PlannedCall,
  TaskContract,
  ToolCall,
  ToolGate,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  Values,
} from "@harness/runtime";
import type { HookDecision } from "./answer.ts";
import { codeOf, HookError, messageOf } from "./errors.ts";
import type { HookEvent } from "./events.ts";
import type { Answer, RunHooks } from "./hooks.ts";
import type { HookInput } from "./rights.ts";

/** Whoever answers the question of a hook: a person at a surface. Without one a question is a refusal. */
export interface Asker {
  ask(question: HookQuestion, signal: AbortSignal): Promise<boolean>;
}

export interface HookQuestion {
  readonly event: HookEvent;
  /** The call as it would run, in one line. */
  readonly summary: string;
  /** Which hooks ask, and why. */
  readonly reason: string;
}

/** So many letters of the beginning, and as many of the end, of what a call has given. The command of a hook has little room. */
const MOST_OF_RESULT = 2_000;
const ERROR_CODE = /^ERR_[A-Z0-9_]{1,60}$/u;

/** How a call ended, as the hooks after it hear it. */
export function resultOf({ ok, code, text }: Ended): NonNullable<HookInput["result"]> {
  const letters = [...text.toWellFormed()];
  const left = letters.length - 2 * MOST_OF_RESULT;
  const short = () =>
    [
      letters.slice(0, MOST_OF_RESULT).join(""),
      `[${left} letters are left out here]`,
      letters.slice(-MOST_OF_RESULT).join(""),
    ].join("\n");
  const known = !ok && code !== undefined && ERROR_CODE.test(code) ? { code } : {};
  return { ok, ...known, text: left <= 0 ? letters.join("") : short() };
}

/** What a hook hears of the end of a call. */
export type Ended = Pick<ToolOutcome, "ok" | "code" | "text">;

export function toolInput(
  event: "PreToolUse" | "PostToolUse",
  contract: TaskContract,
  tool: { readonly name: string; readonly toolClass: ContractTypes["ToolClass"] },
  values: Values,
): HookInput {
  return {
    event,
    session_id: contract.session_id,
    run_id: contract.run_id,
    project_id: contract.project.project_id,
    tool_class: tool.toolClass,
    tool_name: tool.name,
    arguments: values,
  };
}

export interface HookedTools {
  readonly host: ToolHost;
  readonly gate: ToolGate;
}

export function withHooks(
  host: ToolHost,
  gate: ToolGate,
  hooks: RunHooks,
  asker?: Asker,
): HookedTools {
  /** What the hooks said about each call that is on its way. The runtime carries the words of the model, so they are exchanged here. */
  const answers = new Map<string, Answer>();
  const keyOf = ({ turn, callId }: ToolCall) => `${turn}/${callId}`;
  const changed = (call: PlannedCall): PlannedCall => {
    const answer = answers.get(keyOf(call));
    // A call that no hook has seen came another way. It does not run.
    if (answer === undefined) {
      throw new HookError("ERR_HOOK_SKIPPED", "the hooks were not asked about this call");
    }
    return { ...call, values: answer.values };
  };
  const { probe } = host;
  return {
    host: {
      tools: host.tools,
      async plan(call: ToolCall, signal: AbortSignal): Promise<ToolPlan> {
        const { contract, tool, turn } = call;
        const input = toolInput("PreToolUse", contract, tool, call.values as Values);
        const answer = await hooks.dispatch(input, signal, turn);
        if (answer.verdict === "deny") throw new HookError("ERR_HOOK_DENIED", answer.reason);
        const plan = await host.plan({ ...call, values: answer.values }, signal);
        answers.set(keyOf(call), answer);
        return plan;
      },
      async run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
        const real = changed(call);
        const { contract, tool, turn, values } = real;
        const { changed: isChanged } = answers.get(keyOf(call)) as Answer;
        answers.delete(keyOf(call));
        const input = toolInput("PostToolUse", contract, tool, values as Values);
        let outcome: ToolOutcome;
        try {
          outcome = await host.run(real, signal);
        } catch (error) {
          const ended = { ok: false, code: codeOf(error), text: messageOf(error) };
          await hooks.tell({ ...input, result: resultOf(ended) }, signal, turn);
          throw error;
        }
        await hooks.tell({ ...input, result: resultOf(outcome) }, signal, turn);
        const note = "[a hook has changed the arguments of this call]";
        return isChanged ? { ...outcome, text: `${note}\n${outcome.text}` } : outcome;
      },
      ...(probe === undefined ? {} : { probe: probe.bind(host) }),
    },
    gate: {
      async check(call: PlannedCall, signal: AbortSignal): Promise<GateDecision> {
        const real = changed(call);
        const { verdict, reason } = answers.get(keyOf(call)) as Answer;
        const decision = await decide(real, verdict === "ask" ? reason : null, signal);
        if (!decision.allow) answers.delete(keyOf(call));
        return decision;
      },
    },
  };

  /** The rules come first: nobody is asked about a call that they refuse. */
  async function decide(
    call: PlannedCall,
    question: string | null,
    signal: AbortSignal,
  ): Promise<GateDecision> {
    const decision = await gate.check(call, signal);
    if (!decision.allow || question === null) return decision;
    const { summary } = call.plan;
    return mayGoOn(asker, { event: "PreToolUse", summary, reason: question }, signal);
  }
}

/** The answer to a question of a hook, as the runtime reads it. */
export async function mayGoOn(
  asker: Asker | undefined,
  question: HookQuestion,
  signal: AbortSignal,
): Promise<GateDecision> {
  if (asker === undefined) {
    const reason = `a person has to allow this first: ${question.reason}`;
    return { allow: false, code: "ERR_APPROVAL_REQUIRED", reason };
  }
  if (await asker.ask(question, signal)) return { allow: true };
  return { allow: false, code: "ERR_APPROVAL_DENIED", reason: `not allowed: ${question.reason}` };
}

/** The hooks as `packages/tools` asks them: one decision for all of them before a call, and a word after it. */
export interface ToolHooks {
  before(input: HookInput, signal: AbortSignal, callId?: string): Promise<HookDecision>;
  after(input: HookInput, outcome: Ended, signal: AbortSignal, callId?: string): Promise<void>;
}

const MAX_REASON = 512;

export function toolHooks(hooks: RunHooks): ToolHooks {
  const reasonOf = (text: string) => [...text.toWellFormed()].slice(0, MAX_REASON).join("");
  return {
    async before(input, signal, callId) {
      const { verdict, reason, values, changed } = await hooks.dispatch(
        input,
        signal,
        undefined,
        callId,
      );
      if (verdict === "ask" && changed) {
        // One decision of the contract cannot carry both, and either half alone would lose what a hook wanted.
        const text = `the hooks changed the call and want a person to look at it: ${reason}`;
        return { action: "deny", reason: reasonOf(text) };
      }
      if (verdict !== "allow") return { action: verdict, reason: reasonOf(reason) };
      if (!changed) return { action: "allow", reason: "no hook has anything against it" };
      return {
        action: "modify",
        reason: "a hook made the call smaller",
        changed_arguments: values,
      };
    },
    after: (input, outcome, signal, callId) =>
      hooks.tell({ ...input, result: resultOf(outcome) }, signal, undefined, callId),
  };
}

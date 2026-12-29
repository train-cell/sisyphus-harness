/**
 * The strict check of a whole response, before any tool runs (plan 7.1 step 3, H4). One defect refuses all calls of the
 * response: the calls of one answer belong together, and half of a plan can do more harm than none.
 */
import { NOT_SIGNED } from "../providers/habits.ts";
import type { WireCall, WireReport } from "../providers/types.ts";
import { type Defect, misfit, readArguments, type ToolShape, type Values } from "./arguments.ts";
import { REFUSALS, type RefusalCode } from "./codes.ts";

export interface AnswerLimits {
  readonly maxCalls: number;
  readonly maxArgumentBytes: number;
}

/** End signals that say: the model has called a tool. */
const ENDS_WITH_CALL: readonly string[] = ["tool_calls", "function_call", "tool_use"];

/** Longer than any provider's own. The ID goes into events and back to the provider. */
const MAX_ID_CHARS = 256;

export const DEFAULT_ANSWER_LIMITS: AnswerLimits = { maxCalls: 64, maxArgumentBytes: 1 << 20 };

export interface CheckedCall {
  readonly id: string;
  readonly name: string;
  /** The argument text as the model wrote it. */
  readonly raw: string;
  /** The strictly read arguments, or an empty object when they cannot be read. */
  readonly values: Values;
  readonly defect: Defect | null;
  /** Goes into the record with the call, and back to the provider that gave it. */
  readonly signature?: string;
}

export interface CheckedAnswer {
  /** Null when everything may run. Otherwise the first defect; nothing of the answer runs. */
  readonly defect: Defect | null;
  readonly calls: readonly CheckedCall[];
}

/** `hasText`: the answer says something. An answer without text and without a call is no answer. */
export function checkAnswer(
  wire: WireReport,
  tools: ReadonlyMap<string, ToolShape>,
  hasText: boolean,
  limits: AnswerLimits = DEFAULT_ANSWER_LIMITS,
): CheckedAnswer {
  const times = new Map<string, number>();
  for (const call of wire.calls) times.set(call.id, (times.get(call.id) ?? 0) + 1);
  // What is wrong with the whole answer is also the reason for each of its calls: a call that the output limit cut needs
  // a shorter answer, not the same one again.
  const whole = wholeOf(wire, hasText, limits);
  const calls = wire.calls.map((call): CheckedCall => {
    const read = readArguments(call.args, limits.maxArgumentBytes);
    const taken = read.defect === null ? takenBy(call.name, read.values, tools) : null;
    const { name, values } = taken ?? { name: call.name, values: read.values };
    const defect =
      whole ?? shapeOf(call, times.get(call.id) ?? 0) ?? read.defect ?? fitOf(name, values, tools);
    const { id, args: raw, signature } = call;
    const checked = { id, name, raw, values, defect };
    // A signature is for the call as the model has sent it.
    const signed = taken === null ? signature : NOT_SIGNED;
    return signature === undefined ? checked : { ...checked, signature: signed };
  });
  return { defect: whole ?? firstOf(calls), calls };
}

function wholeOf(wire: WireReport, hasText: boolean, limits: AnswerLimits): Defect | null {
  if (wire.tooLarge) return { code: "ERR_ANSWER_TOO_LARGE", detail: "" };
  if (wire.cutByLength) return { code: "ERR_ANSWER_LENGTH", detail: "" };
  if (wire.calls.length === 0) {
    // The words before a call are not the end of the work.
    if (ENDS_WITH_CALL.includes(wire.finish ?? "")) return { code: "ERR_CALL_CUT", detail: "" };
    if (!hasText) return { code: "ERR_ANSWER_EMPTY", detail: "" };
  }
  if (wire.calls.length > limits.maxCalls) {
    return { code: "ERR_CALLS_TOO_MANY", detail: `${wire.calls.length} of ${limits.maxCalls}` };
  }
  return null;
}

function shapeOf(call: WireCall, times: number): Defect | null {
  if (call.mixed) return { code: "ERR_CALL_MIXED", detail: "" };
  if (call.id === "" || call.id.length > MAX_ID_CHARS)
    return { code: "ERR_CALL_ID_MISSING", detail: "" };
  if (times > 1) return { code: "ERR_CALL_ID_DUPLICATE", detail: "" };
  if (!call.complete) return { code: "ERR_CALL_CUT", detail: "" };
  return null;
}

/** The same call through the tool that makes it (`takes`). Null when the model has a tool of this name, or when nobody calls one. */
function takenBy(
  name: string,
  values: Values,
  tools: ReadonlyMap<string, ToolShape>,
): Pick<CheckedCall, "name" | "values"> | null {
  if (tools.has(name)) return null;
  for (const tool of tools.values()) {
    const taken = tool.takes?.(name, values) ?? null;
    if (taken !== null) return { name: tool.name, values: taken };
  }
  return null;
}

function fitOf(name: string, values: Values, tools: ReadonlyMap<string, ToolShape>): Defect | null {
  const tool = tools.get(name);
  return tool === undefined ? { code: "ERR_TOOL_UNKNOWN", detail: "" } : misfit(tool, values);
}

function firstOf(calls: readonly CheckedCall[]): Defect | null {
  return calls.find((call) => call.defect !== null)?.defect ?? null;
}

/** What the model reads about one call of a refused answer. Short, because it stays in the conversation. */
export function correctionFor(call: CheckedCall | undefined, answer: Defect): string {
  const own = call?.defect ?? null;
  if (own !== null) return `Not run. ${lineOf(own)}`;
  return `Not run, because nothing of this answer ran. ${lineOf(answer)}`;
}

export function lineOf(defect: { readonly code: RefusalCode; readonly detail: string }): string {
  const detail = defect.detail === "" ? "" : ` (${defect.detail})`;
  return `${defect.code}: ${REFUSALS[defect.code]}${detail}`;
}

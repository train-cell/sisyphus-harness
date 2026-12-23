/**
 * The strict check of a whole response, before any tool runs (plan 7.1 step 3, H4). One defect refuses all calls of the
 * response: the calls of one answer belong together, and half of a plan can do more harm than none.
 */
import type { JsonObject } from "@earendil-works/pi-ai";
import type { WireCall, WireReport } from "../providers/types.ts";
import { type Defect, misfit, readArguments, type ToolShape } from "./arguments.ts";
import { REFUSALS, type RefusalCode } from "./codes.ts";

export interface AnswerLimits {
  readonly maxCalls: number;
  readonly maxArgumentBytes: number;
}

export const DEFAULT_ANSWER_LIMITS: AnswerLimits = { maxCalls: 64, maxArgumentBytes: 1 << 20 };

export interface CheckedCall {
  readonly id: string;
  readonly name: string;
  /** The strictly read arguments, or an empty object when they cannot be read. */
  readonly values: JsonObject;
  readonly defect: Defect | null;
}

export interface CheckedAnswer {
  /** Null when everything may run. Otherwise the first defect; nothing of the answer runs. */
  readonly defect: Defect | null;
  readonly calls: readonly CheckedCall[];
}

export function checkAnswer(
  wire: WireReport,
  tools: ReadonlyMap<string, ToolShape>,
  limits: AnswerLimits = DEFAULT_ANSWER_LIMITS,
): CheckedAnswer {
  const times = new Map<string, number>();
  for (const call of wire.calls) times.set(call.id, (times.get(call.id) ?? 0) + 1);
  const calls = wire.calls.map((call): CheckedCall => {
    const read = readArguments(call.args, limits.maxArgumentBytes);
    const defect =
      shapeOf(call, times.get(call.id) ?? 0) ?? read.defect ?? fitOf(call, read.values, tools);
    return { id: call.id, name: call.name, values: read.values, defect };
  });
  return { defect: wholeOf(wire, limits) ?? firstOf(calls), calls };
}

function wholeOf(wire: WireReport, limits: AnswerLimits): Defect | null {
  if (wire.tooLarge) return { code: "ERR_ANSWER_TOO_LARGE", detail: "" };
  if (wire.cutByLength) return { code: "ERR_ANSWER_LENGTH", detail: "" };
  if (wire.calls.length > limits.maxCalls) {
    return { code: "ERR_CALLS_TOO_MANY", detail: `${wire.calls.length} of ${limits.maxCalls}` };
  }
  return null;
}

function shapeOf(call: WireCall, times: number): Defect | null {
  if (call.mixed) return { code: "ERR_CALL_MIXED", detail: "" };
  if (call.id === "") return { code: "ERR_CALL_ID_MISSING", detail: "" };
  if (times > 1) return { code: "ERR_CALL_ID_DUPLICATE", detail: "" };
  if (!call.complete) return { code: "ERR_CALL_CUT", detail: "" };
  return null;
}

function fitOf(
  call: WireCall,
  values: JsonObject,
  tools: ReadonlyMap<string, ToolShape>,
): Defect | null {
  const tool = tools.get(call.name);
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

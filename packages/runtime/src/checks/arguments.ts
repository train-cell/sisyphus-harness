/** The arguments of one tool call: strict JSON, one object, and a fit with the schema that needs no help. */
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { ContractError, canonicalJson, type JsonValue, parseStrict } from "@harness/protocol";
import { isRefusalCode, type RefusalCode } from "./codes.ts";

/** The arguments of a call: an object of JSON values. */
export type Values = { [name: string]: JsonValue };

export interface ToolShape {
  readonly name: string;
  readonly description: string;
  readonly parameters: object;
  /**
   * What a model has probably meant with arguments that do not fit, and what is wanted in their place: one sentence for the answer, or null.
   * It gets the arguments as they came. The names of the tool are in it, and never a value.
   */
  readonly explains?: (values: Values) => string | null;
  /**
   * For a tool that calls others: its own arguments for a call that the model has sent under the name of one of these, or null when it calls none
   * of this name. The list of tools in a request never changes during a run, so a tool that the model was shown later is not in it.
   */
  readonly takes?: (name: string, values: Values) => Values | null;
}

export interface Defect {
  readonly code: RefusalCode;
  /** What exactly is wrong, for the model. Never the arguments themselves. */
  readonly detail: string;
}

const MAX_DETAIL = 300;

/** Two members, not one value: arguments may look like anything, also like a defect. */
export interface ReadArguments {
  readonly values: Values;
  readonly defect: Defect | null;
}

/** Reads the argument text. A call without any text is a call without arguments, as every provider sends it. */
export function readArguments(raw: string, maxBytes: number): ReadArguments {
  if (raw.trim() === "") return { values: {}, defect: null };
  try {
    const value = parseStrict(raw, maxBytes);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { values: {}, defect: { code: "ERR_ARGUMENTS_NOT_OBJECT", detail: "" } };
    }
    return { values: value, defect: null };
  } catch (error) {
    if (error instanceof ContractError && isRefusalCode(error.code)) {
      return { values: {}, defect: { code: error.code, detail: error.message } };
    }
    throw error;
  }
}

/**
 * Null when the arguments fit the schema as they are. The vendor's check bends values until they fit: it reads "42" as a
 * number, cuts 1.5 to 1 and drops a null. A tool would then run with something that the model never wrote, so arguments
 * that had to be bent do not fit.
 */
export function misfit(tool: ToolShape, values: Values): Defect | null {
  let fitted: unknown;
  try {
    fitted = validateToolArguments(
      { name: tool.name, description: tool.description, parameters: tool.parameters },
      { type: "toolCall", id: "", name: tool.name, arguments: values },
    );
  } catch (error) {
    return misfits(tool, values, problemsIn(error));
  }
  if (canonicalJson(fitted) === canonicalJson(values)) return null;
  const where = firstDifference(values, fitted, "") || "the whole object";
  return misfits(tool, values, `wrong type at ${where}`);
}

function misfits(tool: ToolShape, values: Values, problem: string): Defect {
  const detail = [problem, tool.explains?.(values) ?? ""].filter((part) => part !== "").join(": ");
  return { code: "ERR_TOOL_ARGUMENTS", detail };
}

/** The lines of the vendor's message that name a path. The rest repeats the arguments. */
function problemsIn(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  const lines = text.split("\n").filter((line) => line.startsWith("  - "));
  const found = lines.map((line) => line.slice(4).trim()).join("; ");
  return [...found].slice(0, MAX_DETAIL).join("");
}

function firstDifference(left: unknown, right: unknown, path: string): string | null {
  if (typeof left === "object" && left !== null && typeof right === "object" && right !== null) {
    if (Array.isArray(left) !== Array.isArray(right)) return path;
    const before = left as Record<string, unknown>;
    const after = right as Record<string, unknown>;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const found = firstDifference(before[key], after[key], path === "" ? key : `${path}.${key}`);
      if (found !== null) return found;
    }
    return null;
  }
  return Object.is(left, right) ? null : path;
}

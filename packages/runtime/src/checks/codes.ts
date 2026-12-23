/**
 * Why a response of a model is refused (plan 7.1, H4). Each reason has a stable code. For the argument text the codes are
 * those of the strict reader of the contracts, so the same defect has the same name everywhere.
 */
export const REFUSALS = {
  ERR_ANSWER_LENGTH:
    "the output limit cut the answer, so it may be incomplete. Send a shorter one.",
  ERR_ANSWER_TOO_LARGE: "the answer is larger than allowed. Send a shorter one.",
  ERR_ANSWER_EMPTY: "the answer has no text and no tool call. Answer, or call a tool.",
  ERR_CALLS_TOO_MANY: "the answer has too many tool calls. Send fewer at once.",
  ERR_CALL_ID_MISSING: "the call has no usable ID. Send it again with an ID of its own.",
  ERR_CALL_ID_DUPLICATE: "two calls have the same ID. Send them again, each with an ID of its own.",
  ERR_CALL_MIXED: "the pieces of two calls came mixed up. Send the calls again.",
  ERR_CALL_CUT: "the call did not arrive whole. Send it again.",
  ERR_TOOL_UNKNOWN: "there is no tool with this name. Use one of the tools that you were given.",
  ERR_TOOL_ARGUMENTS: "the arguments do not fit the schema of the tool. Correct them.",
  ERR_ARGUMENTS_NOT_OBJECT: "the arguments must be one JSON object. Correct them.",
  ERR_JSON_SIZE: "the arguments are larger than allowed. Send less at once.",
  ERR_JSON_SYNTAX: "the arguments are not valid JSON. Correct them.",
  ERR_JSON_DUPLICATE_KEY: "the arguments have the same key twice. Send each key once.",
  ERR_JSON_NUMBER: "the arguments have a number that is not finite. Send a finite number.",
  ERR_JSON_DEPTH: "the arguments are nested too deeply. Send a flatter object.",
  ERR_JSON_UNICODE: "the arguments have broken Unicode text. Send valid text.",
} as const;

export type RefusalCode = keyof typeof REFUSALS;

export function isRefusalCode(code: string): code is RefusalCode {
  return Object.hasOwn(REFUSALS, code);
}

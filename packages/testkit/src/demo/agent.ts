/**
 * The replay agent: asks the replay player for the next turn and turns it into text and tool calls.
 * The player decides which recorded turn plays; this file does not know what the turn means (plan §11.3).
 */
import type { Finish } from "../replay/cassette.ts";
import type { NeutralMessage, ReplayRequest } from "../replay/neutral.ts";
import type { ReplayPlayer } from "../replay/player.ts";
import { argumentText, blocksOf } from "../replay/script.ts";
import { type Counts, normalizeUsage } from "../replay/usage.ts";
import type { ToolCall } from "./tools.ts";

export interface AgentStep {
  text: string;
  calls: ToolCall[];
  finish: Finish["kind"];
  /** Null when nobody reported it, and for a turn that broke off: the counts come at its end. */
  usage: Counts | null;
  turnIndex: number;
}

export function playStep(
  player: ReplayPlayer,
  model: string,
  history: readonly NeutralMessage[],
): AgentStep {
  const request: ReplayRequest = {
    source: "stream",
    model,
    messages: [...history],
    tools: [],
    options: {},
  };
  const { turn } = player.next(request);
  const blocks = blocksOf(turn);
  const finish = turn.finish.kind;
  const arrived = finish !== "cut" && finish !== "error";
  return {
    text: blocks
      .flatMap((block) => (block.kind === "text" ? block.pieces.map((piece) => piece.text) : []))
      .join(""),
    calls: blocks.flatMap((block) =>
      block.kind === "tool"
        ? [{ id: block.id, name: block.name, arguments: argumentText(block) }]
        : [],
    ),
    finish,
    usage: arrived && turn.usage !== null ? normalizeUsage(turn.usage) : null,
    turnIndex: turn.index,
  };
}

/** Why this turn as a whole cannot be used, or null. Nothing of such a turn counts: the host asks again. */
export function brokenTurn(step: AgentStep): string | null {
  if (step.finish === "cut") return "ERR_TURN_CUT";
  if (step.finish === "error") return "ERR_TURN_FAILED";
  if (step.calls.length === 0 && (step.finish !== "stop" || step.text === ""))
    return "ERR_TURN_INCOMPLETE";
  return null;
}

/**
 * Why this call must not run, or null (plan H4.4). Only the finish `tool_use` says that all calls of a
 * turn arrived whole. An ID that occurs twice would make one result answer two calls.
 */
export function refusedCall(
  call: ToolCall,
  step: AgentStep,
  usedIds: ReadonlySet<string>,
): string | null {
  if (step.finish !== "tool_use")
    return `ERR_TOOL_INCOMPLETE: the turn ended with ${step.finish}, so its tool calls may be cut`;
  if (usedIds.has(call.id) || step.calls.filter((item) => item.id === call.id).length > 1)
    return `ERR_TOOL_DUPLICATE_ID: the call ID ${call.id} was used more than once`;
  return null;
}

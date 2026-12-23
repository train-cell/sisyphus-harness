/**
 * The replay agent: asks the replay player for the next turn and turns it into text and tool calls.
 * The player decides which recorded turn plays; this file does not know what the turn means (plan §11.3).
 */

import type { NeutralMessage, ReplayRequest } from "../replay/neutral.ts";
import type { ReplayPlayer } from "../replay/player.ts";
import { argumentText, blocksOf } from "../replay/script.ts";
import { type Counts, normalizeUsage } from "../replay/usage.ts";
import type { ToolCall } from "./tools.ts";

export interface AgentStep {
  text: string;
  calls: ToolCall[];
  usage: Counts | null;
  turnIndex: number;
  requestNumber: number;
  matched: boolean;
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
  const played = player.next(request);
  const blocks = blocksOf(played.turn);
  const text = blocks
    .flatMap((block) => (block.kind === "text" ? block.pieces.map((piece) => piece.text) : []))
    .join("");
  const calls = blocks.flatMap((block) =>
    block.kind === "tool"
      ? [{ id: block.id, name: block.name, arguments: argumentText(block) }]
      : [],
  );
  return {
    text,
    calls,
    usage: played.turn.usage === null ? null : normalizeUsage(played.turn.usage),
    turnIndex: played.turn.index,
    requestNumber: played.requestNumber,
    matched: played.matched,
  };
}

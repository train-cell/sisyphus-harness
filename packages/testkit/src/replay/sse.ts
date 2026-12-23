/**
 * Wire framing for the two streamed APIs the test kit serves. Each event carries the delay that comes
 * before it, so the HTTP server can wait the way the cassette says, or not wait at all when injected.
 */
import type { Turn } from "./cassette.ts";
import { type Block, blocksOf, type ToolBlock } from "./script.ts";
import { type Counts, NO_COUNTS, wireUsage } from "./usage.ts";

export interface WireEvent {
  delayMs: number;
  text: string;
}

export interface StreamInput {
  turn: Turn;
  id: string;
  model: string;
  created: number;
  counts: Counts | null;
  /** The connection ends after the last piece: no finish, no usage and no end marker. */
  cut: boolean;
}

function openaiData(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

const OPENAI_FINISH: Record<"stop" | "tool_use" | "length", string> = {
  stop: "stop",
  tool_use: "tool_calls",
  length: "length",
};

/** OpenAI-compatible chat completion chunks, ending with usage when the cassette gives it. */
export function openaiStream(input: StreamInput): WireEvent[] {
  const { turn, id, model, created } = input;
  const events: WireEvent[] = [];
  const frame = (
    delta: Record<string, unknown>,
    delayMs: number,
    finish: string | null = null,
  ): void => {
    const body = {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
    events.push({ delayMs, text: openaiData(body) });
  };
  frame({ role: "assistant", content: "" }, 0);
  let toolOrdinal = -1;
  for (const block of blocksOf(turn)) {
    if (block.kind === "text") {
      for (const piece of block.pieces) frame({ content: piece.text }, piece.delayMs);
    } else if (block.kind === "thinking") {
      for (const piece of block.pieces) frame({ reasoning_content: piece.text }, piece.delayMs);
    } else {
      toolOrdinal += 1;
      frame(
        {
          tool_calls: [
            {
              index: toolOrdinal,
              id: block.id,
              type: "function",
              function: { name: block.name, arguments: "" },
            },
          ],
        },
        block.startDelayMs,
      );
      for (const piece of block.args) {
        frame(
          { tool_calls: [{ index: toolOrdinal, function: { arguments: piece.text } }] },
          piece.delayMs,
        );
      }
    }
  }
  if (input.cut) return events;
  if (
    turn.finish.kind === "stop" ||
    turn.finish.kind === "tool_use" ||
    turn.finish.kind === "length"
  ) {
    frame({}, 0, OPENAI_FINISH[turn.finish.kind]);
  }
  if (input.counts !== null) {
    const usage = wireUsage("openai", input.counts);
    events.push({
      delayMs: 0,
      text: openaiData({ id, object: "chat.completion.chunk", created, model, choices: [], usage }),
    });
  }
  events.push({ delayMs: 0, text: "data: [DONE]\n\n" });
  return events;
}

function anthropicEvent(name: string, data: unknown, delayMs: number): WireEvent {
  return { delayMs, text: `event: ${name}\ndata: ${JSON.stringify(data)}\n\n` };
}

const ANTHROPIC_STOP: Record<"stop" | "tool_use" | "length", string> = {
  stop: "end_turn",
  tool_use: "tool_use",
  length: "max_tokens",
};

function anthropicBlockStart(block: Block, index: number): WireEvent[] {
  if (block.kind === "text") {
    return [
      anthropicEvent(
        "content_block_start",
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
        0,
      ),
    ];
  }
  if (block.kind === "thinking") {
    const start = { type: "thinking", thinking: "", signature: "" };
    return [
      anthropicEvent(
        "content_block_start",
        { type: "content_block_start", index, content_block: start },
        0,
      ),
    ];
  }
  const start = { type: "tool_use", id: block.id, name: block.name, input: {} };
  return [
    anthropicEvent(
      "content_block_start",
      { type: "content_block_start", index, content_block: start },
      block.startDelayMs,
    ),
  ];
}

function anthropicPieces(block: Block, index: number): WireEvent[] {
  if (block.kind === "text") {
    return block.pieces.map((piece) =>
      anthropicEvent(
        "content_block_delta",
        { type: "content_block_delta", index, delta: { type: "text_delta", text: piece.text } },
        piece.delayMs,
      ),
    );
  }
  if (block.kind === "thinking") {
    return block.pieces.map((piece) =>
      anthropicEvent(
        "content_block_delta",
        {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: piece.text },
        },
        piece.delayMs,
      ),
    );
  }
  return (block as ToolBlock).args.map((piece: { text: string; delayMs: number }) =>
    anthropicEvent(
      "content_block_delta",
      {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: piece.text },
      },
      piece.delayMs,
    ),
  );
}

/** Anthropic Messages stream: message_start, one block per content block, message_delta and message_stop. */
export function anthropicStream(input: StreamInput): WireEvent[] {
  const { turn, id, model } = input;
  const inputUsage =
    input.counts === null ? undefined : wireUsage("anthropic", { ...input.counts, output: null });
  const outputUsage =
    input.counts === null
      ? undefined
      : wireUsage("anthropic", { ...NO_COUNTS, output: input.counts.output });
  const events: WireEvent[] = [
    anthropicEvent(
      "message_start",
      {
        type: "message_start",
        message: {
          id,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: inputUsage ?? {},
        },
      },
      0,
    ),
  ];
  const blocks = blocksOf(turn);
  blocks.forEach((block, index) => {
    events.push(...anthropicBlockStart(block, index), ...anthropicPieces(block, index));
    // The cut is inside the last block. A stop event would say that this block arrived whole.
    if (input.cut && index === blocks.length - 1) return;
    events.push(anthropicEvent("content_block_stop", { type: "content_block_stop", index }, 0));
  });
  if (input.cut) return events;
  if (
    turn.finish.kind === "stop" ||
    turn.finish.kind === "tool_use" ||
    turn.finish.kind === "length"
  ) {
    const delta = { stop_reason: ANTHROPIC_STOP[turn.finish.kind], stop_sequence: null };
    events.push(
      anthropicEvent(
        "message_delta",
        { type: "message_delta", delta, usage: outputUsage ?? {} },
        0,
      ),
    );
    events.push(anthropicEvent("message_stop", { type: "message_stop" }, 0));
  }
  return events;
}

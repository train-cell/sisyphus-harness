/**
 * Turns a turn's chunks into content blocks. Every front end (the in-process stream and the HTTP
 * servers) plays the same blocks, so one cassette means the same content in both.
 */
import type { Turn } from "./cassette.ts";

export interface Piece {
  text: string;
  delayMs: number;
}

export type Block =
  | { kind: "text"; pieces: Piece[] }
  | { kind: "thinking"; pieces: Piece[] }
  | { kind: "tool"; id: string; name: string; startDelayMs: number; args: Piece[] };

export type ToolBlock = Extract<Block, { kind: "tool" }>;

/** Consecutive text chunks form one block. A tool call starts a new block, and its arguments follow it. */
export function blocksOf(turn: Turn): Block[] {
  const blocks: Block[] = [];
  let last: Block | undefined;
  for (const chunk of turn.chunks) {
    if (chunk.type === "tool_call") {
      last = {
        kind: "tool",
        id: chunk.id,
        name: chunk.name,
        startDelayMs: chunk.delayMs,
        args: [],
      };
      blocks.push(last);
    } else if (chunk.type === "tool_args") {
      if (last?.kind !== "tool") {
        throw new Error(
          "tool arguments without a tool call; the cassette check should have refused it",
        );
      }
      last.args.push({ text: chunk.text, delayMs: chunk.delayMs });
    } else {
      const piece: Piece = { text: chunk.text, delayMs: chunk.delayMs };
      const kind = chunk.type === "thinking" ? "thinking" : "text";
      if (last !== undefined && last.kind !== "tool" && last.kind === kind) {
        last.pieces.push(piece);
      } else {
        const block: Block =
          kind === "thinking"
            ? { kind: "thinking", pieces: [piece] }
            : { kind: "text", pieces: [piece] };
        blocks.push(block);
        last = block;
      }
    }
  }
  return blocks;
}

/** The raw argument text of a tool block, exactly as the model sent it. */
export function argumentText(block: ToolBlock): string {
  return block.args.map((piece) => piece.text).join("");
}

/**
 * A server that checks thinking as the documentation of Anthropic says its models of today do (platform.claude.com, "Prefix checks on thinking
 * blocks", read on 2026-12-28): the signature of a block remembers what stood before it, and which block of thinking came before. When a request
 * brings the block back behind something else, the answer is 400. No real server of theirs was asked.
 */
import { createHash } from "node:crypto";
import {
  anthropicSse,
  type RawAnswer,
  type RawServer,
  rawServer,
  type Seen,
} from "./raw-server.ts";

type Block = { readonly type: string; readonly [name: string]: unknown };
interface Body {
  readonly system?: unknown;
  readonly tools?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: string | Block[] }[];
}

/** What the server says after it has thought: words, or one call. */
export type Step =
  | { readonly say: string }
  | { readonly call: string; readonly name: string; readonly input: unknown };

const isThinking = ({ type }: Block): boolean =>
  type === "thinking" || type === "redacted_thinking";
const signatureOf = (block: Block): string => String(block.signature ?? block.data ?? "");

/** The marks for the cache are no content, and neither is the form in which a text is written. */
const plain = (value: unknown): string =>
  JSON.stringify(value, (name, inner) => (name === "cache_control" ? undefined : inner));
const blocksOf = (content: string | Block[]): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : content;

/** The first block that is bound to another conversation, and the signature for the next one. */
function read(body: Body, between: string): { readonly bad: string | null; readonly next: string } {
  const hash = createHash("sha256");
  hash.update(plain([body.system ?? null, body.tools ?? null, between]));
  let last = "";
  const sign = () => `sig-${hash.copy().update(`after ${last}`).digest("base64")}`;
  let bad: string | null = null;
  body.messages.forEach(({ role, content }, at) => {
    const blocks = blocksOf(content);
    const thinking = blocks.filter(isThinking);
    if (thinking.length > 0) {
      const wanted = sign();
      if (thinking.some((block) => signatureOf(block) !== wanted))
        bad ??= `messages.${at}.content.0`;
      last = wanted;
    }
    hash.update(plain([role, blocks.filter((block) => !isThinking(block))]));
  });
  return { bad, next: sign() };
}

function answerTo(request: Seen, step: Step, redacted: boolean, between: string): RawAnswer {
  const { bad, next } = read(JSON.parse(request.body) as Body, between);
  if (bad !== null) {
    const message = `${bad}: this thinking block is bound to a different conversation`;
    return {
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }),
    };
  }
  const isCall = "call" in step;
  const usage = { input_tokens: 10, output_tokens: 5 };
  const start = { id: "msg_1", type: "message", role: "assistant", model: "claude", content: [] };
  const thought = redacted
    ? [
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "redacted_thinking", data: next },
        },
      ]
    : [
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "" } },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: next },
        },
      ];
  const block = isCall
    ? { type: "tool_use", id: step.call, name: step.name, input: {} }
    : { type: "text", text: "" };
  const delta = isCall
    ? { type: "input_json_delta", partial_json: JSON.stringify(step.input) }
    : { type: "text_delta", text: step.say };
  return {
    body: anthropicSse([
      { type: "message_start", message: { ...start, usage } } as { type: string },
      ...thought,
      { type: "content_block_stop", index: 0 } as { type: string },
      { type: "content_block_start", index: 1, content_block: block } as { type: string },
      { type: "content_block_delta", index: 1, delta } as { type: string },
      { type: "content_block_stop", index: 1 } as { type: string },
      {
        type: "message_delta",
        delta: { stop_reason: isCall ? "tool_use" : "end_turn" },
        usage,
      } as { type: string },
      { type: "message_stop" },
    ]),
  };
}

export interface ClaudeOptions {
  /** Its thinking comes without a word of it, as after a filter for safety. */
  readonly redacted?: boolean;
  /** From its second request on a program on the way writes something else into the instructions, and nobody hears of it. */
  readonly changedOnTheWay?: boolean;
}

/** Takes the steps in order, one for each request that it accepts. */
export function claudeServer(
  steps: readonly Step[],
  { redacted = false, changedOnTheWay = false }: ClaudeOptions = {},
): Promise<RawServer> {
  let [taken, asked] = [0, 0];
  return rawServer((request) => {
    asked += 1;
    const step = steps[Math.min(taken, steps.length - 1)] ?? { say: "" };
    const between = changedOnTheWay && asked > 1 ? "something else" : "";
    const answer = answerTo(request, step, redacted, between);
    if (answer.status === undefined) taken += 1;
    return answer;
  });
}

/** The signatures of the thinking in a request, in order. */
export const thinkingIn = ({ body }: Seen): string[] =>
  (JSON.parse(body) as Body).messages.flatMap(({ content }) =>
    blocksOf(content).filter(isThinking).map(signatureOf),
  );

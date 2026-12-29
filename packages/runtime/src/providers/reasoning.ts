/**
 * Thinking of `/v1/responses` that goes back to the provider (plan H8, §7.3). The provider keeps nothing of it (`store: false`), so it gives
 * each piece closed, as `encrypted_content`, and the harness brings it with the next request. It fits only where it was made: from GPT-6.2 on
 * the provider takes a piece out without an error when the conversation before it has changed, and with every model when the conversation goes
 * to another family of models (https://developers.openai.com/api/docs/guides/reasoning, "Reasoning item removal across requests", read on
 * 2026-12-28). `bound.ts` tells why each piece remembers what stood before it. Here the conversation is a flat list, so what one answer has
 * said is a run of items in it.
 */
import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import { signaturesOf, type Tied } from "./bound.ts";
import type { Body } from "./weight.ts";
import { type Fields, fields } from "./wire.ts";

/** The word by which a request asks for closed thinking. With `store: false` OpenAI gives it without the word too, and still takes the word (the same page). */
export const CLOSED_THINKING = "reasoning.encrypted_content";

const isThinking = (item: Fields): boolean => item.type === "reasoning";
const isOfAnswer = (item: Fields): boolean =>
  isThinking(item) || item.type === "function_call" || item.role === "assistant";

/** The closed text of a piece. Null: the server gave none, so it is lost for the provider, and nobody can bind it. */
const closedIn = (item: Fields | null): string | null =>
  typeof item?.encrypted_content === "string" && item.encrypted_content !== ""
    ? item.encrypted_content
    : null;

function closedOf(signature: string): string | null {
  try {
    return closedIn(fields(JSON.parse(signature)));
  } catch {
    // intentionally ignored: thinking of a provider with another form, whose signature is no JSON. It is not sent here at all.
    return null;
  }
}

/** What goes back of a piece. Its readable text does not: a server that shows it has sent it for a person. */
const thinkingFor = ({ id, summary, encrypted_content }: Fields): Fields => ({
  type: "reasoning",
  id,
  summary: Array.isArray(summary) ? summary : [],
  encrypted_content,
});

/**
 * What one answer has said, with its thinking or with none of it. The provider refuses thinking with nothing behind it, and an item under
 * its own ID without the thinking that led to it: no page that was read says so, it is known from the vendor client and from reports of others.
 * So the last piece is left out when the answer ended with it, and a message whose thinking
 * stays away gets an ID that the provider does not know.
 */
function answerFor(
  run: readonly Fields[],
  place: number,
  isBound: (item: Fields) => boolean,
): Fields[] {
  const items = run.slice(0, run.findLastIndex((item) => !isThinking(item)) + 1);
  const thinking = items.filter(isThinking);
  if (thinking.length > 0 && thinking.every(isBound))
    return items.map((item) => (isThinking(item) ? thinkingFor(item) : item));
  return items
    .filter((item) => !isThinking(item))
    .map((item, at) =>
      item.role === "assistant" ? { ...item, id: `msg_said_${place + at}` } : item,
    );
}

/** A body for `/v1/responses` with only the thinking that stands where it was made. */
export function withBoundReasoning(body: Body, conversation: readonly Message[]): Tied {
  const made = new Map(
    signaturesOf(conversation).map(([signature, stoodBefore]) => [
      closedOf(signature),
      stoodBefore,
    ]),
  );
  const read = createHash("sha256");
  const now = () => read.copy().digest("hex");
  const input: Fields[] = [];
  const add = (...items: readonly Fields[]) => {
    for (const item of items) read.update(`${JSON.stringify(item)}\n`);
    input.push(...items);
  };
  read.update(`${JSON.stringify([body.instructions ?? null, body.tools ?? null])}\n`);
  let run: Fields[] = [];
  const endAnswer = () => {
    const stood = now();
    const isBound = (item: Fields) => {
      const closed = closedIn(item);
      return closed !== null && made.get(closed) === stood;
    };
    add(...answerFor(run, input.length, isBound));
    run = [];
  };
  for (const one of Array.isArray(body.input) ? (body.input as unknown[]) : []) {
    const item = fields(one);
    if (item === null) continue;
    if (isOfAnswer(item)) {
      run.push(item);
    } else {
      endAnswer();
      add(item);
    }
  }
  endAnswer();
  return { body: { ...body, input }, stoodBefore: now() };
}

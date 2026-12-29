/**
 * The third form of the replay server: `/v1/responses` of OpenAI. The conversation is a flat list of items, and the answer comes as events
 * with names, each item between its beginning and its end
 * (https://developers.openai.com/api/reference/resources/responses/streaming-events, read on 2026-12-28).
 */
import { message, type NeutralMessage, type NeutralTool, textOf } from "./neutral.ts";
import { argumentText, type Block, blocksOf } from "./script.ts";
import type { StreamInput, WireEvent } from "./sse.ts";
import { wireUsage } from "./usage.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The parts have names of their own here, and mean the same. */
const PARTS: Readonly<Record<string, string>> = {
  input_text: "text",
  output_text: "text",
  input_image: "image",
};

const wordsOf = (content: unknown): string =>
  textOf(
    Array.isArray(content)
      ? content.filter(isObject).map((part) => ({
          ...part,
          type: PARTS[String(part.type)] ?? String(part.type),
        }))
      : content,
  );

const ROLES: Readonly<Record<string, NeutralMessage["role"]>> = {
  system: "system",
  developer: "system",
  assistant: "assistant",
};

/** What a model has said and called in one answer lies side by side in the list, and is one message in the other two forms. */
export function responsesMessages(input: unknown): NeutralMessage[] {
  const out: NeutralMessage[] = [];
  let answer: NeutralMessage | null = null;
  const said = (): NeutralMessage => {
    if (answer === null) {
      answer = message("assistant", "");
      out.push(answer);
    }
    return answer;
  };
  const items = Array.isArray(input) ? input.filter(isObject) : [{ role: "user", content: input }];
  for (const item of items as Json[]) {
    if (item.type === "reasoning") {
      said();
    } else if (item.type === "function_call") {
      said().toolCalls.push({
        id: String(item.call_id ?? ""),
        name: String(item.name ?? ""),
        arguments: String(item.arguments ?? ""),
      });
    } else if (item.type === "function_call_output") {
      answer = null;
      out.push(message("tool", wordsOf(item.output), { toolCallId: String(item.call_id ?? "") }));
    } else {
      const role = ROLES[String(item.role)] ?? "user";
      const text = wordsOf(item.content);
      if (role === "assistant") {
        const mine = said();
        mine.text = [mine.text, text].filter((one) => one !== "").join("\n");
      } else {
        answer = null;
        out.push(message(role, text));
      }
    }
  }
  return out;
}

export function responsesTools(raw: unknown): NeutralTool[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObject).map((tool) => ({
    name: String(tool.name ?? ""),
    description: String(tool.description ?? ""),
    parameters: tool.parameters ?? {},
  }));
}

const FAMILIES = { text: "msg", thinking: "rs", tool: "fc" } as const;

/** An item as it stands in the answer: empty when it begins, whole when it ends. */
function itemOf(block: Block, id: string, status: "in_progress" | "completed" | "incomplete") {
  const isWhole = status !== "in_progress";
  if (block.kind === "tool") {
    const { id: call_id, name } = block;
    const given = isWhole ? argumentText(block) : "";
    return { id, type: "function_call", status, call_id, name, arguments: given };
  }
  const text = block.pieces.map((piece) => piece.text).join("");
  if (block.kind === "thinking") {
    // Nobody but the provider can read the closed text, so any text stands for it.
    const summary = isWhole ? [{ type: "summary_text", text }] : [];
    return { id, type: "reasoning", summary, encrypted_content: isWhole ? `closed-${id}` : "" };
  }
  const content = isWhole ? [{ type: "output_text", text, annotations: [] }] : [];
  return { id, type: "message", status, role: "assistant", content };
}

/** The events between the beginning and the end of an item. `isCut`: the connection ends after the last piece. */
function* insideOf(block: Block, item_id: string, output_index: number, isCut: boolean) {
  const at = { item_id, output_index };
  if (block.kind === "tool") {
    const type = "response.function_call_arguments";
    for (const { text, delayMs } of block.args)
      yield { delayMs, data: { type: `${type}.delta`, ...at, delta: text } };
    if (!isCut)
      yield { delayMs: 0, data: { type: `${type}.done`, ...at, arguments: argumentText(block) } };
    return;
  }
  const text = block.pieces.map((piece) => piece.text).join("");
  const [part, name, place, partOf] =
    block.kind === "thinking"
      ? (["reasoning_summary_part", "reasoning_summary_text", "summary_index", "summary"] as const)
      : (["content_part", "output_text", "content_index", "output"] as const);
  const where = { ...at, [place]: 0 };
  const partWith = (words: string) => ({ type: `${partOf}_text`, text: words });
  yield {
    delayMs: 0,
    data: { type: `response.${part}.added`, ...where, part: partWith("") },
  };
  for (const piece of block.pieces)
    yield {
      delayMs: piece.delayMs,
      data: { type: `response.${name}.delta`, ...where, delta: piece.text },
    };
  if (isCut) return;
  yield { delayMs: 0, data: { type: `response.${name}.done`, ...where, text } };
  yield { delayMs: 0, data: { type: `response.${part}.done`, ...where, part: partWith(text) } };
}

/** The events of one answer. They have no end marker: the last one says how the answer ended. */
export function responsesStream(input: StreamInput): WireEvent[] {
  const { turn, id, model, created: created_at, counts, cut } = input;
  const events: WireEvent[] = [];
  const send = (data: { readonly type: string } & Json, delayMs = 0): void => {
    const numbered = { ...data, sequence_number: events.length };
    events.push({ delayMs, text: `event: ${data.type}\ndata: ${JSON.stringify(numbered)}\n\n` });
  };
  const isShort = turn.finish.kind === "length";
  const response = {
    ...{ id, object: "response", created_at, model, status: "in_progress", error: null },
    ...{ incomplete_details: null, output: [] as unknown[], store: false, usage: null },
  };
  send({ type: "response.created", response });
  send({ type: "response.in_progress", response });
  const blocks = blocksOf(turn);
  blocks.forEach((block, output_index) => {
    const isLast = output_index === blocks.length - 1;
    const item_id = `${FAMILIES[block.kind]}_${id.replace(/^resp_/, "")}_${output_index}`;
    const wait = block.kind === "tool" ? block.startDelayMs : 0;
    const begun = itemOf(block, item_id, "in_progress");
    send({ type: "response.output_item.added", output_index, item: begun }, wait);
    for (const { data, delayMs } of insideOf(block, item_id, output_index, cut && isLast))
      send(data, delayMs);
    // The cut is inside the last block. Its end would say that this block arrived whole.
    if (cut && isLast) return;
    const item = itemOf(block, item_id, isShort && isLast ? "incomplete" : "completed");
    response.output.push(item);
    send({ type: "response.output_item.done", output_index, item });
  });
  if (cut) return events;
  const status = isShort ? "incomplete" : "completed";
  send({
    type: `response.${status}`,
    response: {
      ...{ ...response, status },
      incomplete_details: isShort ? { reason: "max_output_tokens" } : null,
      usage: counts === null ? null : wireUsage("openai-responses", counts),
    },
  });
  return events;
}

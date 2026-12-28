/**
 * The stream of `/v1/responses` and a server that keeps the rules of the conversation there, as the documentation of OpenAI tells them. No
 * real server of theirs was asked. Read on 2026-12-28:
 *
 * - the events, their members and their order: https://developers.openai.com/api/reference/resources/responses/streaming-events
 * - thinking that comes back closed and has to stand where it was made: https://developers.openai.com/api/docs/guides/reasoning
 * - what is kept when nobody says anything: https://developers.openai.com/api/docs/guides/your-data
 */
import { createHash } from "node:crypto";
import { type RawAnswer, type RawServer, rawServer, type Seen } from "./raw-server.ts";

export interface ResponseEvent {
  readonly type: string;
  readonly [name: string]: unknown;
}
export type Item = { readonly type?: string; readonly [name: string]: unknown };

/** Each event with its type as its name and with its number. */
export const responsesSse = (events: readonly ResponseEvent[]): string =>
  events
    .map((event, sequence_number) => ({ ...event, sequence_number }))
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

const RESPONSE = { id: "resp_1", object: "response", created_at: 1, model: "m", error: null };
export const USAGE = {
  ...{ input_tokens: 75, input_tokens_details: { cached_tokens: 32, cache_write_tokens: 8 } },
  ...{ output_tokens: 1_186, output_tokens_details: { reasoning_tokens: 1_024 } },
  total_tokens: 1_261,
};

export const begun: ResponseEvent = {
  type: "response.created",
  response: { ...RESPONSE, status: "in_progress", output: [], usage: null },
};
/** The last event. `why`: the members that say how it ended. */
export const over = (
  status: "completed" | "incomplete" | "failed",
  why: Record<string, unknown> = {},
): ResponseEvent => ({
  type: `response.${status}`,
  response: { ...RESPONSE, status, incomplete_details: null, output: [], usage: USAGE, ...why },
});

const item = (type: string, output_index: number, one: Item): ResponseEvent => ({
  type: `response.output_item.${type}`,
  output_index,
  item: one,
});
export const added = (at: number, one: Item): ResponseEvent => item("added", at, one);
export const done = (at: number, one: Item): ResponseEvent => item("done", at, one);

export const callOf = (n: number, args = "", more: Item = {}): Item => ({
  ...{ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: "read" },
  ...{ arguments: args, status: args === "" ? "in_progress" : "completed", ...more },
});
export const piece = (at: number, delta: string): ResponseEvent => ({
  type: "response.function_call_arguments.delta",
  ...{ item_id: `fc_${at + 1}`, output_index: at, delta },
});
export const whole = (at: number, args: string): ResponseEvent => ({
  type: "response.function_call_arguments.done",
  ...{ item_id: `fc_${at + 1}`, output_index: at, arguments: args },
});

/** A message of the model. `kind`: it answers, or it refuses to. */
export function words(
  at: number,
  text: string,
  kind: "output_text" | "refusal" = "output_text",
  more: Item = {},
): ResponseEvent[] {
  const id = String(more.id ?? `msg_${at}`);
  const where = { item_id: id, output_index: at, content_index: 0 };
  const name = kind === "output_text" ? "text" : "refusal";
  const partOf = (said: string) => ({ type: kind, [name]: said, annotations: [] });
  const message = { type: "message", id, role: "assistant", ...more };
  return [
    added(at, { ...message, status: "in_progress", content: [] }),
    { type: "response.content_part.added", ...where, part: partOf("") },
    { type: `response.${kind}.delta`, ...where, delta: text, logprobs: [] },
    { type: `response.${kind}.done`, ...where, [name]: text, logprobs: [] },
    { type: "response.content_part.done", ...where, part: partOf(text) },
    done(at, { ...message, status: "completed", content: [partOf(text)] }),
  ];
}

export const thought = (
  at: number,
  id: string,
  encrypted_content: string | null,
): ResponseEvent[] => {
  const one = { type: "reasoning", id, summary: [] };
  return [added(at, { ...one, encrypted_content: "" }), done(at, { ...one, encrypted_content })];
};

/** What the server says after it has thought: words, or calls. */
export type Step = { readonly say: string } | { readonly calls: readonly string[] };

export interface ResponsesBody {
  readonly instructions?: unknown;
  readonly tools?: unknown;
  readonly input: readonly Item[];
  readonly store?: unknown;
  readonly include?: unknown;
  readonly reasoning?: { readonly effort?: string };
  readonly [name: string]: unknown;
}

const isOfModel = ({ type, role }: Item): boolean =>
  type === "reasoning" || type === "function_call" || role === "assistant";

/** What the model reads of an item. Its ID and its state are none of that. */
const readOf = ({ id: _id, status: _status, ...rest }: Item): string => JSON.stringify(rest);

/** What is wrong with a conversation, in the words of the provider, and the closed text of the next thinking. */
function look(
  body: ResponsesBody,
  pairs: ReadonlyMap<string, string>,
  between: string,
): { readonly wrong: { code: string | null; message: string } | null; readonly next: string } {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([body.instructions ?? null, body.tools ?? null, between]));
  const seal = () => `gAAAA${hash.copy().digest("base64url")}`;
  let wrong: { code: string | null; message: string } | null = null;
  const refuse = (message: string, code: string | null = null) => {
    wrong ??= { code, message };
  };
  if (body.store !== false) refuse("this test keeps nothing at the provider");
  const { input } = body;
  for (let at = 0; at < input.length; ) {
    if (!isOfModel(input[at] as Item)) {
      hash.update(readOf(input[at] as Item));
      at += 1;
      continue;
    }
    // Everything that one answer has said was made behind the same words.
    const end = input.findIndex((one, index) => index >= at && !isOfModel(one));
    const answer = input.slice(at, end === -1 ? input.length : end);
    const sealed = seal();
    for (const [index, one] of answer.entries()) {
      const id = String(one.id ?? "");
      if (one.type === "reasoning") {
        if (one.encrypted_content !== sealed)
          refuse(
            `The encrypted content for item ${id} could not be verified. Reason: Encrypted content could not be decrypted or parsed.`,
            "invalid_encrypted_content",
          );
        if (answer[index + 1] === undefined)
          refuse(
            `Item '${id}' of type 'reasoning' was provided without its required following item.`,
          );
      }
      const pair = pairs.get(id);
      if (pair !== undefined && !answer.some((other) => other.id === pair))
        refuse(
          `Item '${id}' of type '${one.type}' was provided without its required 'reasoning' item: '${pair}'.`,
        );
    }
    for (const one of answer) hash.update(readOf(one));
    at += answer.length;
  }
  return { wrong, next: seal() };
}

export interface ResponsesOptions {
  /** From its second request on a program on the way writes something else into the instructions, and nobody hears of it. */
  readonly changedOnTheWay?: boolean;
  /** It thinks a second time in its answer, between its words and its calls. */
  readonly thinksTwice?: boolean;
}

/** Takes the steps in order, one for each request that it accepts. */
export function responsesServer(
  steps: readonly Step[],
  { changedOnTheWay = false, thinksTwice = false }: ResponsesOptions = {},
): Promise<RawServer> {
  let [taken, asked] = [0, 0];
  /** Which thinking belongs to an item with this ID. */
  const pairs = new Map<string, string>();
  return rawServer((request): RawAnswer => {
    asked += 1;
    const step = steps[Math.min(taken, steps.length - 1)] ?? { say: "" };
    const between = changedOnTheWay && asked > 1 ? "something else" : "";
    const { wrong, next } = look(JSON.parse(request.body) as ResponsesBody, pairs, between);
    if (wrong !== null)
      return {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          error: { type: "invalid_request_error", param: "input", ...(wrong as object) },
        }),
      };
    taken += 1;
    const events = [begun, ...thought(0, `rs_${taken}`, next)];
    if ("say" in step) {
      pairs.set(`msg_${taken}`, `rs_${taken}`);
      events.push(
        ...words(1, step.say, "output_text", { id: `msg_${taken}`, phase: "final_answer" }),
      );
    } else {
      pairs.set(`msg_${taken}`, `rs_${taken}`);
      events.push(
        ...words(1, "Κοιτάζω.", "output_text", { id: `msg_${taken}`, phase: "commentary" }),
      );
      if (thinksTwice) events.push(...thought(2, `rs_${taken}b`, next));
      for (const [index, id] of step.calls.entries()) {
        const at = (thinksTwice ? 3 : 2) + index;
        const [open, full] = ["", '{"path":"note.md"}'].map((args) =>
          callOf(at, args, { id: `fc_${id}`, call_id: id }),
        ) as [Item, Item];
        pairs.set(`fc_${id}`, `rs_${taken}${thinksTwice ? "b" : ""}`);
        const where = { item_id: `fc_${id}`, output_index: at };
        const text = "response.function_call_arguments";
        events.push(
          added(at, open),
          ...['{"path":', '"note.md"}'].map((delta) => ({
            ...{ type: `${text}.delta`, ...where, delta },
          })),
          { type: `${text}.done`, ...where, arguments: '{"path":"note.md"}' },
          done(at, full),
        );
      }
    }
    return { body: responsesSse([...events, over("completed")]) };
  });
}

export const bodyOf = ({ body }: Seen): ResponsesBody => JSON.parse(body) as ResponsesBody;

/** The closed thinking of a request, in order. */
export const reasoningIn = (seen: Seen): Item[] =>
  bodyOf(seen).input.filter(({ type }) => type === "reasoning");

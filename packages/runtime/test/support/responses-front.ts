/**
 * A server that speaks `/v1/responses` and asks one with the form of chat behind it, as a gateway does it. So every model that a test plays
 * in the form of chat can be asked in the second form of OpenAI too. All other pages are those of the server behind it.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  added,
  begun,
  bodyOf,
  callOf,
  done,
  type Item,
  over,
  type ResponseEvent,
  type ResponsesBody,
  USAGE,
} from "./responses-server.ts";

type Fields = { readonly [name: string]: unknown };

export interface ResponsesFront {
  /** With `/v1`, as somebody writes it down. */
  readonly url: string;
  readonly bodies: ResponsesBody[];
  close(): Promise<void>;
}

/** One request in the form of chat, with the words of the instructions first. */
function asChat({ instructions, input, tools, max_output_tokens, model }: ResponsesBody): Fields {
  const messages: Fields[] =
    typeof instructions === "string" ? [{ role: "system", content: instructions }] : [];
  for (const item of input) {
    if (item.type === "function_call") {
      const call = {
        ...{ id: item.call_id, type: "function" },
        function: { name: item.name, arguments: item.arguments },
      };
      const last = messages.at(-1);
      if (last?.role === "assistant")
        messages[messages.length - 1] = {
          ...last,
          tool_calls: [...((last.tool_calls as unknown[] | undefined) ?? []), call],
        };
      else messages.push({ role: "assistant", content: null, tool_calls: [call] });
    } else if (item.type === "function_call_output") {
      messages.push({ role: "tool", tool_call_id: item.call_id, content: wordsOf(item.output) });
    } else if (item.role !== undefined) {
      const role = item.role === "developer" ? "system" : item.role;
      messages.push({ role, content: wordsOf(item.content) });
    }
  }
  return {
    ...{ model, messages, stream: true, stream_options: { include_usage: true } },
    ...(max_output_tokens === undefined ? {} : { max_tokens: max_output_tokens }),
    ...(tools === undefined
      ? {}
      : {
          tools: (tools as Fields[]).map(({ type: _, ...own }) => ({
            ...{ type: "function", function: own },
          })),
        }),
  };
}

const wordsOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : (content as { readonly text?: string }[]).map(({ text = "" }) => text).join("\n");

/** Tells one stream of chat as the events of `/v1/responses`. */
class Telling {
  readonly #items: { readonly open: Item; text: string }[] = [];
  readonly #calls = new Map<number, number>();
  #words: number | null = null;
  #finish: string | null = null;
  #usage: Fields | null = null;
  readonly #send: (event: ResponseEvent) => void;

  constructor(send: (event: ResponseEvent) => void) {
    this.#send = send;
    send(begun);
  }

  hears(chunk: Fields): void {
    this.#usage = (chunk.usage as Fields | null | undefined) ?? this.#usage;
    const [choice] = (chunk.choices ?? []) as Fields[];
    if (choice === undefined) return;
    const delta = (choice.delta ?? {}) as { content?: string | null; tool_calls?: Fields[] };
    if (delta.content) this.#says(delta.content);
    for (const call of delta.tool_calls ?? []) this.#calling(call);
    this.#finish = (choice.finish_reason as string | null | undefined) ?? this.#finish;
  }

  /** False when the server behind has broken off: then this one does the same. */
  ends(): boolean {
    if (this.#finish === null) return false;
    for (const [at, { open, text }] of this.#items.entries()) {
      const isCall = open.type === "function_call";
      if (isCall)
        this.#send({
          type: "response.function_call_arguments.done",
          ...{ item_id: open.id, output_index: at, arguments: text },
        });
      const whole = isCall ? { arguments: text } : { content: [partOf(text)] };
      this.#send(done(at, { ...open, ...whole, status: "completed" }));
    }
    const { prompt_tokens = 0, completion_tokens = 0, prompt_tokens_details } = this.#usage ?? {};
    const usage = {
      ...{ ...USAGE, input_tokens: prompt_tokens, output_tokens: completion_tokens },
      input_tokens_details: prompt_tokens_details ?? {},
      ...{
        output_tokens_details: {},
        total_tokens: Number(prompt_tokens) + Number(completion_tokens),
      },
    };
    this.#send(
      this.#finish === "length"
        ? over("incomplete", { incomplete_details: { reason: "max_output_tokens" }, usage })
        : over("completed", { usage }),
    );
    return true;
  }

  #begins(open: Item): number {
    const at = this.#items.push({ open, text: "" }) - 1;
    this.#send(added(at, open));
    return at;
  }

  #says(delta: string): void {
    if (this.#words === null) {
      const id = `msg_${this.#items.length}`;
      const open = { type: "message", id, role: "assistant", status: "in_progress", content: [] };
      this.#words = this.#begins(open);
      const where = { item_id: id, output_index: this.#words, content_index: 0 };
      this.#send({ type: "response.content_part.added", ...where, part: partOf("") });
    }
    const item = this.#items[this.#words] as { readonly open: Item; text: string };
    item.text += delta;
    const where = { item_id: item.open.id, output_index: this.#words, content_index: 0 };
    this.#send({ type: "response.output_text.delta", ...where, delta });
  }

  #calling({ index, id, function: named }: Fields): void {
    const { name, arguments: delta = "" } = (named ?? {}) as { name?: string; arguments?: string };
    let at = this.#calls.get(Number(index));
    if (at === undefined) {
      at = this.#begins(callOf(this.#items.length + 1, "", { call_id: id, name }));
      this.#calls.set(Number(index), at);
    }
    const item = this.#items[at] as { readonly open: Item; text: string };
    item.text += delta;
    this.#send({
      type: "response.function_call_arguments.delta",
      ...{ item_id: item.open.id, output_index: at, delta },
    });
  }
}

const partOf = (text: string) => ({ type: "output_text", text, annotations: [] });

async function told(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const piece of request) text += String(piece);
  return text;
}

async function answer(
  response: ServerResponse,
  given: Response,
  isGone: () => boolean,
): Promise<void> {
  response.writeHead(200, { "content-type": "text/event-stream" });
  let sequence_number = 0;
  const telling = new Telling((event) => {
    const data = JSON.stringify({ ...event, sequence_number });
    sequence_number += 1;
    response.write(`event: ${event.type}\ndata: ${data}\n\n`);
  });
  let rest = "";
  const letters = new TextDecoder();
  for await (const piece of given.body as unknown as AsyncIterable<Uint8Array>) {
    if (isGone()) return;
    rest += letters.decode(piece, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines)
      if (line.startsWith("data: {")) telling.hears(JSON.parse(line.slice(6)) as Fields);
  }
  if (telling.ends()) response.end();
  else response.destroy();
}

/** `behind` is the address of a server in the form of chat, with or without `/v1`. */
export async function responsesFront(behind: string): Promise<ResponsesFront> {
  const { origin } = new URL(behind);
  const bodies: ResponsesBody[] = [];
  const server = createServer(async (request, response) => {
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    const { url: path = "/", method = "GET", headers } = request;
    const body = await told(request);
    const isAsked = path === "/v1/responses";
    if (isAsked) bodies.push(bodyOf({ body } as Parameters<typeof bodyOf>[0]));
    const { authorization } = headers;
    try {
      const given = await fetch(`${origin}${isAsked ? "/v1/chat/completions" : path}`, {
        method,
        signal: gone.signal,
        headers: {
          "content-type": "application/json",
          ...(authorization === undefined ? {} : { authorization }),
        },
        ...(method === "GET"
          ? {}
          : { body: isAsked ? JSON.stringify(asChat(bodies.at(-1) as ResponsesBody)) : body }),
      });
      if (isAsked && given.ok) return await answer(response, given, () => gone.signal.aborted);
      response.writeHead(given.status, {
        "content-type": given.headers.get("content-type") ?? "application/json",
      });
      response.end(await given.text());
    } catch {
      // intentionally ignored: whoever asked has gone, or the server behind has hung up, and this one does the same
      response.destroy();
    }
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    bodies,
    close: async () => {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    },
  };
}

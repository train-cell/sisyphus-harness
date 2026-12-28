/**
 * Servers that answer in the form of each provider that the plan names (H8): what they read, what they refuse, and how their pieces look.
 * Written on 2026-12-26 from what each of them says about itself: the sources of Ollama (`openai/openai.go`) and vLLM
 * (`chat_completion/protocol.py`), the page of llama.cpp's server, the pages of LM Studio, OpenRouter and Gemini, and the client of OpenAI.
 * No page is a server, so a real one can still differ: `models check` asks it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

type Fields = Record<string, unknown>;
interface Sent extends Fields {
  readonly model: string;
  readonly messages: readonly {
    readonly role: string;
    readonly content?: unknown;
    readonly tool_calls?: readonly Fields[];
  }[];
  readonly tools?: readonly unknown[];
}

/** What a server says in one piece. `last` is the chunk with the reason of the end. */
interface Said {
  readonly text: readonly string[];
  readonly call: { readonly id: string; readonly name: string; readonly args: string } | null;
  readonly finish: "stop" | "length" | "tool_calls";
  readonly input: number;
  readonly output: number;
}

interface Refusal {
  readonly status: number;
  readonly body: unknown;
}

export interface Kind {
  readonly name: string;
  /** Where the real one is. On this computer it is the address of the played one. */
  readonly address: string | null;
  /** The names under which it reads the longest answer. */
  readonly limits: readonly string[];
  readonly refusal: (status: number, message: string, sent?: Sent) => unknown;
  /** What it does not take, before anything else is looked at. */
  readonly refuses?: (sent: Sent) => string | null;
  readonly takesAnyModel?: boolean;
  /** The chunks of an answer. Those that a kind does not name are as OpenAI sends them. */
  readonly begin?: Fields;
  readonly callAtOnce?: boolean;
  readonly beside?: Fields;
  readonly finishWithText?: boolean;
  readonly usageChunk?: (usage: Fields, finish: string) => Fields;
  /** Tokens that are thought, count for the limit and the whole, and are named nowhere. */
  readonly thinking?: number;
  readonly signature?: string;
  readonly comment?: string;
}

const error = (body: Fields) => ({ error: body });
const SIGNATURE = Buffer.from("η υπογραφή της Google").toString("base64");
/** What the page of Gemini's OpenAI form names. It refuses every other member. */
const GEMINI_READS = [
  ...["model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens"],
  ...["tools", "tool_choice", "reasoning_effort", "response_format", "temperature", "top_p", "n"],
  ...["stop", "extra_body", "parallel_tool_calls"],
];

export const KINDS: readonly Kind[] = [
  {
    name: "Ollama",
    address: null,
    limits: ["max_completion_tokens", "max_tokens"],
    refusal: (status, message) =>
      error({
        message,
        type: status === 404 ? "not_found_error" : "invalid_request_error",
        param: null,
        code: null,
      }),
    begin: { role: "assistant", content: "" },
    beside: { system_fingerprint: "fp_ollama" },
    callAtOnce: true,
  },
  {
    name: "llama.cpp",
    address: null,
    limits: ["max_completion_tokens", "max_tokens"],
    refusal: (code, message) => error({ code, message, type: "invalid_request_error" }),
    takesAnyModel: true,
    begin: { role: "assistant", content: null },
    beside: { timings: { predicted_per_second: 41.5 } },
  },
  {
    name: "vLLM",
    address: null,
    limits: ["max_completion_tokens", "max_tokens"],
    refusal: (code, message) =>
      error({
        message,
        type: code === 404 ? "NotFoundError" : "BadRequestError",
        param: null,
        code,
      }),
    begin: { role: "assistant", content: "" },
    beside: { prompt_token_ids: null },
  },
  {
    name: "LM Studio",
    address: null,
    limits: ["max_tokens"],
    refusal: (_status, message) => error({ message, type: "invalid_request_error" }),
  },
  {
    name: "OpenAI",
    address: "https://api.openai.com/v1",
    limits: ["max_completion_tokens"],
    refusal: (_status, message) => error({ message, type: "invalid_request_error", code: null }),
    refuses: ({ max_tokens }) =>
      max_tokens === undefined ? null : "Unsupported parameter: 'max_tokens'.",
  },
  {
    name: "Gemini",
    address: "https://generativelanguage.googleapis.com/v1beta/openai",
    limits: ["max_completion_tokens", "max_tokens"],
    // Its errors come in a list.
    refusal: (code, message) => [error({ code, message, status: "INVALID_ARGUMENT" })],
    refuses: (sent) => {
      const other = Object.keys(sent).find((name) => !GEMINI_READS.includes(name));
      if (other !== undefined) return `Unknown name "${other}": Cannot find field.`;
      const turn = sent.messages.slice(sent.messages.findLastIndex(({ role }) => role === "user"));
      const naked = turn.some(
        ({ tool_calls: [first] = [] }) =>
          first !== undefined && !JSON.stringify(first).includes(SIGNATURE),
      );
      return naked ? "Function call in the 1. content block is missing a thought_signature." : null;
    },
    callAtOnce: true,
    finishWithText: true,
    signature: SIGNATURE,
    thinking: 4,
  },
  {
    name: "OpenRouter",
    address: "https://openrouter.ai/api/v1",
    limits: ["max_tokens"],
    refusal: (code, message) => error({ code, message, metadata: {} }),
    comment: ": OPENROUTER PROCESSING\n\n",
    // Its last chunk has a choice that says the end a second time.
    usageChunk: (usage, finish) => ({
      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: finish }],
      usage: { ...usage, cost: 0.00014 },
    }),
  },
];

/** What goes wrong at a server. */
export interface Faults {
  readonly list?: "none" | "without the model";
  readonly end?: "never" | "says stop when it cuts";
  readonly limit?: "not read";
  readonly pieces?: "all at once";
  readonly usage?: "none" | "zero";
  readonly letters?: "broken";
  readonly calls?: "refused" | "as text" | "half" | "without an ID" | "never";
  readonly results?: "refused";
  readonly afterStop?: "dead";
  /** How long it is silent before each piece. */
  readonly silentMs?: number;
  /** Whoever comes without this key learns nothing, not even which models there are. */
  readonly key?: string;
  /** Its list says how much the model reads at once, in the way of vLLM and oMLX. */
  readonly window?: number;
  /** What another model reads that stands behind it in the list. */
  readonly windowOfOther?: number;
  /** What it says to one question in the place of what its model would say. Null: as always. */
  readonly instead?: (question: string, sent: Sent) => Partial<Said> | Refusal | "hangs up" | null;
}

export interface PlayedServer {
  readonly url: string;
  readonly bodies: Sent[];
}

export const MODEL_ID = "a-model";
const open: Server[] = [];

export async function closePlayed(): Promise<void> {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

// stands in: the servers of others, which no test may ask. The client that asks them is the real one.
export async function played(kind: Kind, faults: Faults = {}): Promise<PlayedServer> {
  const bodies: Sent[] = [];
  let wasStopped = false;
  let atWork = 0;
  const refuse = (response: ServerResponse, status: number, message: string) =>
    json(response, { status, body: kind.refusal(status, message) });
  const server = createServer(async (request, response) => {
    const path = (request.url ?? "").replace(/^\/v1/, "");
    if (faults.key !== undefined && request.headers.authorization !== `Bearer ${faults.key}`)
      return refuse(response, 401, "Invalid API key");
    if (path === "/models") {
      if (faults.list === "none") return refuse(response, 404, "there is no such page");
      const id = faults.list === undefined ? MODEL_ID : "another-model";
      return json(response, {
        status: 200,
        body: {
          object: "list",
          data: [
            { id, ...(faults.window === undefined ? {} : { max_model_len: faults.window }) },
            ...(faults.windowOfOther === undefined
              ? []
              : [{ id: "a-larger-model", max_model_len: faults.windowOfOther }]),
          ],
        },
      });
    }
    // The questions that only one kind of server knows, for example how much a model reads at once.
    if (path !== "/chat/completions") return refuse(response, 404, "there is no such page");
    const sent = JSON.parse(await textOf(request)) as Sent;
    bodies.push(sent);
    // One answer after the other, as a small server does it. So it has seen by now that somebody has gone away.
    while (atWork > 0) await pause(1);
    if (wasStopped && faults.afterStop === "dead")
      return refuse(response, 500, "the only place is taken");
    const other = faults.instead?.(questionIn(sent), sent) ?? null;
    if (other === "hangs up") return void request.socket.destroy();
    if (other !== null && "status" in other) return json(response, other);
    const isThere = sent.model === MODEL_ID && faults.list !== "without the model";
    if (!isThere && kind.takesAnyModel !== true)
      return refuse(response, 404, `model '${sent.model}' not found`);
    const why = kind.refuses?.(sent) ?? null;
    if (why !== null) return refuse(response, 400, why);
    if (faults.calls === "refused" && sent.tools !== undefined)
      return refuse(response, 400, `${sent.model} does not support tools`);
    if (faults.results === "refused" && sent.messages.at(-1)?.role === "tool")
      return refuse(response, 400, "Unexpected role 'tool'");
    response.writeHead(200, { "content-type": "text/event-stream" });
    atWork += 1;
    response.on("close", () => {
      atWork -= 1;
      wasStopped ||= !response.writableFinished;
    });
    if (kind.comment !== undefined) response.write(kind.comment);
    const said = { ...answerTo(kind, faults, sent), ...other };
    for (const chunk of chunksOf(kind, faults, sent, said)) {
      if (faults.silentMs !== undefined) await pause(faults.silentMs);
      if (response.destroyed) return;
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      await pause(1);
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, bodies };
}

function json(response: ServerResponse, { status, body }: Refusal): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function textOf(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const piece of request) text += String(piece);
  return text;
}

const questionIn = (sent: Sent) => String(sent.messages.at(-1)?.content ?? "");

/** The model of all of them: it does what the kit asks for, and nothing else. A token is a word or four letters. */
function answerTo(kind: Kind, faults: Faults, sent: Sent): Said {
  const last = sent.messages.at(-1);
  const question = questionIn(sent);
  const input = JSON.stringify(sent.messages).length >> 2;
  const wantsCall = last?.role === "user" && sent.tools !== undefined && faults.calls !== "never";
  const args = JSON.stringify({ text: "γάλα και ψωμί" });
  if (wantsCall && faults.calls !== "as text") {
    const call = {
      id: faults.calls === "without an ID" ? "" : "call_1",
      name: "save_note",
      args: faults.calls === "half" ? args.slice(0, -4) : args,
    };
    return { text: [], call, finish: "tool_calls", input, output: 12 };
  }
  const whole = wantsCall
    ? `<tool_call>{"name":"save_note","arguments":${args}}</tool_call>`
    : question.startsWith("Repeat exactly this: ")
      ? question.slice("Repeat exactly this: ".length)
      : question.startsWith("Write the numbers")
        ? Array.from({ length: 60 }, (_, at) => `number ${at + 1}`).join("\n")
        : "yes";
  const text = whole.match(/[\s\S]{1,4}/gu) ?? [];
  const most = faults.limit === "not read" ? undefined : kind.limits.map((name) => sent[name]);
  const limit = Number(
    most?.find((value) => typeof value === "number") ?? Number.POSITIVE_INFINITY,
  );
  const kept = text.slice(0, limit - (kind.thinking ?? 0));
  return {
    text: kept,
    call: null,
    finish: kept.length < text.length ? "length" : "stop",
    input,
    output: kept.length,
  };
}

function* chunksOf(kind: Kind, faults: Faults, sent: Sent, said: Said): Generator<Fields> {
  const chunk = (delta: Fields, finish_reason: string | null = null, more: Fields = {}) => ({
    ...{ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: sent.model },
    choices: [{ index: 0, delta, finish_reason }],
    ...kind.beside,
    ...more,
  });
  const finish =
    faults.end === "says stop when it cuts" && said.finish === "length" ? "stop" : said.finish;
  if (kind.begin !== undefined) yield chunk(kind.begin);
  const pieces = faults.pieces === "all at once" ? [said.text.join("")] : said.text;
  const texts =
    faults.letters === "broken" ? pieces.map((one) => one.replace("λ", "\ufffd")) : pieces;
  const isEnded = faults.end === "never";
  for (const [at, content] of texts.entries()) {
    const isLast = kind.finishWithText === true && at === texts.length - 1;
    yield chunk({ content }, isLast && !isEnded ? finish : null);
  }
  if (said.call !== null) yield* callOf(kind, said.call, chunk);
  if (!isEnded && (kind.finishWithText !== true || texts.length === 0)) yield chunk({}, finish);
  if (faults.usage === "none") return;
  const isZero = faults.usage === "zero";
  const [prompt_tokens, completion_tokens] = isZero ? [0, 0] : [said.input, said.output];
  const total_tokens = prompt_tokens + completion_tokens + (isZero ? 0 : (kind.thinking ?? 0));
  const usage = { prompt_tokens, completion_tokens, total_tokens };
  yield {
    ...chunk({}),
    choices: [],
    usage,
    ...kind.usageChunk?.(usage, finish),
  };
}

function* callOf(
  kind: Kind,
  { id, name, args }: NonNullable<Said["call"]>,
  chunk: (delta: Fields) => Fields,
): Generator<Fields> {
  const signed =
    kind.signature === undefined
      ? {}
      : { extra_content: { google: { thought_signature: kind.signature } } };
  const begin = { index: 0, id, type: "function", ...signed };
  if (kind.callAtOnce === true) {
    yield chunk({ tool_calls: [{ ...begin, function: { name, arguments: args } }] });
    return;
  }
  yield chunk({ tool_calls: [{ ...begin, function: { name, arguments: "" } }] });
  for (const piece of args.match(/[\s\S]{1,5}/gu) ?? [])
    yield chunk({ tool_calls: [{ index: 0, function: { arguments: piece } }] });
}

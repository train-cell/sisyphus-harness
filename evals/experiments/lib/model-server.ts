/**
 * A played model behind an address, as a server on this computer would stand there. The words come from a replay server of the test kit. This
 * part adds what a recording cannot know: how many tokens a request really has, what of it the cache already holds, and how long an answer
 * takes when several are asked for at once. The numbers follow fixed rules, so the same requests always give the same numbers.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Cassette,
  type ReplayServer,
  startReplayServer,
} from "../../../packages/testkit/src/index.ts";
import { digestOf } from "./recording.ts";

/** How long the played model takes. All of it is made up, and nothing here says how fast a real one is. */
export interface Pace {
  /** For one answer, however short it is. */
  readonly answer_ms: number;
  /** For each token that it writes. */
  readonly token_ms: number;
  /** Answers that it gives at once. Whoever comes later waits in the line. */
  readonly at_once: number;
  /** From the second answer at once on, each one more makes all of them slower by this share. */
  readonly slower: number;
}

export const AT_ONCE: Pace = { answer_ms: 0, token_ms: 0, at_once: 64, slower: 0 };

/** One request, as the played provider counts it. */
export interface PlayedCall {
  readonly model: string;
  readonly status: number;
  /** Null for a request that got no answer. */
  readonly usage: PlayedUsage | null;
  /** In the line, before anybody worked on it. */
  readonly waited_ms: number;
  readonly answer_ms: number;
  /** The recording says what the model does here. When it does not, the attempt is worth nothing. */
  readonly is_recorded: boolean;
  /** The names of the tools that came with their definitions. */
  readonly offered: readonly string[];
  /** Something that this model heeds stood in the request. */
  readonly is_told: boolean;
}

/** In the words of the provider whose dialect it speaks. */
export interface PlayedUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly prompt_tokens_details: { readonly cached_tokens: number };
}

export interface ModelServer {
  readonly url: string;
  readonly calls: readonly PlayedCall[];
  /** All that the newest request said to the model. Empty before the first one. */
  last(): string;
  /** The recording begins anew, for the same task once more. The cache keeps what it has, so this time it is warm. */
  again(): Promise<void>;
  close(): Promise<void>;
}

export interface ModelServerOptions {
  readonly model: string;
  readonly cassette: Cassette;
  readonly contextWindow: number;
  readonly pace?: Pace;
  /** The server says that it hands the words on to this computer. */
  readonly sentTo?: string;
  /** Words of the harness that this model heeds. The recording can ask whether one of them stands in the request. */
  readonly heeds?: readonly string[];
}

/** Four bytes are one token. Real models count in other ways, and all arms are counted in this one. */
const BYTES_PER_TOKEN = 4;
/** What providers do: a short beginning is not kept, and what is kept is kept in blocks. */
const CACHE_LEAST = 1_024;
const CACHE_BLOCK = 128;

export const tokensOf = (bytes: number): number => Math.ceil(bytes / BYTES_PER_TOKEN);

export async function startModelServer(options: ModelServerOptions): Promise<ModelServer> {
  const { model, cassette, contextWindow, pace = AT_ONCE, sentTo, heeds = [] } = options;
  let replay = await startReplayServer(cassette);
  const calls: PlayedCall[] = [];
  let newest = "";
  const asked: Buffer[] = [];
  const line = new Slots(pace.at_once);
  // One after the other, so that the replay server sees the requests in the order in which they are counted here.
  let last: Promise<unknown> = Promise.resolve();
  const play = (body: Buffer): Promise<Played> => {
    const next = last.then(async () => {
      const said = await fetch(`${replay.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: withOffered(body, heeds),
      });
      return { said, text: await said.text(), isRecorded: isMatched(replay) };
    });
    last = next.catch(() => undefined); // intentionally ignored: whoever asked gets the error
    return next;
  };

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const body = await bodyOf(request);
    const cameAt = performance.now();
    await line.enter();
    const startedAt = performance.now();
    const words = wordsOf(body);
    const cached = cachedOf(words, asked);
    asked.push(words);
    newest = saidIn(parsed(body));
    const offered = offeredIn(body);
    const is_told = isToldIn(body, heeds);
    const at = calls.push({ ...OPEN, offered, is_told }) - 1;
    try {
      const { said, text, isRecorded } = await play(body);
      const usage = said.ok
        ? {
            prompt_tokens: tokensOf(words.length),
            completion_tokens: tokensOf(writtenIn(text)),
            prompt_tokens_details: { cached_tokens: cached },
          }
        : null;
      // How many work at once is looked at when the answer begins, as a real server notices it.
      const share = 1 + pace.slower * Math.max(0, line.inside - 1);
      const own = pace.answer_ms + pace.token_ms * (usage?.completion_tokens ?? 0);
      if (own > 0) await sleep(own * share);
      calls[at] = {
        ...{ model, status: said.status, usage, is_recorded: isRecorded, offered, is_told },
        waited_ms: Math.round(startedAt - cameAt),
        answer_ms: Math.round(performance.now() - startedAt),
      };
      const headers = Object.fromEntries(
        ["content-type", "retry-after", "retry-after-ms"].flatMap((name) => {
          const value = said.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      );
      response.writeHead(said.status, headers);
      response.end(usage === null ? text : withUsage(text, usage));
    } finally {
      line.leave();
    }
  };

  const OPEN: PlayedCall = {
    ...{ model, status: 0, usage: null, waited_ms: 0, answer_ms: 0 },
    ...{ is_recorded: true, offered: [], is_told: false },
  };
  const server = createServer((request, response) => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (request.method === "POST" && path === "/v1/chat/completions") {
      answer(request, response).catch((error: unknown) => {
        if (response.headersSent) response.destroy();
        else json(response, 500, { error: { message: String(error) } });
      });
      return;
    }
    const known = aboutIt(path, model, contextWindow, sentTo);
    json(response, known === null ? 404 : 200, known ?? { error: { message: "not here" } });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    last: () => newest,
    async again() {
      await last;
      await replay.close();
      replay = await startReplayServer(cassette);
    },
    async close() {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      await replay.close();
    },
  };
}

/**
 * What the server tells everybody, in the form of the family that tells its exact version. So the same played model is the same model in
 * every attempt, whatever its port is.
 */
function aboutIt(path: string, id: string, window: number, sentTo?: string): object | null {
  switch (path) {
    case "/v1/models":
      return { object: "list", data: [{ id, object: "model", created: 0, owned_by: "library" }] };
    case "/api/tags": {
      const away = sentTo === undefined ? {} : { remote_host: sentTo };
      return { models: [{ name: id, model: id, digest: digestOf(`played ${id}`), ...away }] };
    }
    case "/api/ps":
      return { models: [{ name: id, model: id, context_length: window }] };
    default:
      return null;
  }
}

/** Places at work, first come, first served. */
class Slots {
  inside = 0;
  readonly #size: number;
  readonly #waiting: (() => void)[] = [];
  constructor(size: number) {
    this.#size = size;
  }
  async enter(): Promise<void> {
    if (this.inside < this.#size) {
      this.inside += 1;
      return;
    }
    // Whoever leaves gives the place on, so it is never free in between.
    await new Promise<void>((next) => this.#waiting.push(next));
  }
  leave(): void {
    const next = this.#waiting.shift();
    if (next === undefined) this.inside -= 1;
    else next();
  }
}

interface Played {
  readonly said: Response;
  readonly text: string;
  readonly isRecorded: boolean;
}

const isMatched = ({ player }: ReplayServer): boolean => player.requests.at(-1)?.matched === true;

interface Asked {
  readonly tools?: readonly { readonly function?: { readonly name?: string } }[];
  readonly messages?: readonly { readonly content?: unknown }[];
}

const parsed = (body: Buffer): Asked => JSON.parse(body.toString("utf8")) as Asked;

/** Some programs send the text as one string and some as a list of pieces. */
const textOf = ({ content }: { readonly content?: unknown }): string =>
  Array.isArray(content)
    ? content.map((piece: { readonly text?: string }) => piece.text ?? "").join("")
    : typeof content === "string"
      ? content
      : "";

const saidIn = ({ messages = [] }: Asked): string => messages.map(textOf).join("\n");

const isToldIn = (body: Buffer, heeds: readonly string[]): boolean => {
  const said = heeds.length === 0 ? "" : saidIn(parsed(body));
  return heeds.some((words) => said.includes(words));
};

const offeredIn = (body: Buffer): readonly string[] =>
  (parsed(body).tools ?? []).map((tool) => tool.function?.name ?? "");

/** What an agent of a task in parts is told: what its own part is, or that it does everything that the parts have left. */
const ERRAND = /Your part is [a-z0-9-]+:\n(.+)/;
const REST = "Several agents have worked on this in parts, and now you do the rest by yourself";

/**
 * What a model does depends on the tools that it has and on the part that is its own. A recording can only ask for words in the last message
 * and in results of tools, so it finds both in one message more: `[offered] NAME` for each tool, and `[part] WHAT`, `[rest]` or `[alone]`.
 * `[told]` or `[untold]` says whether something that this model heeds stands anywhere in the request. Only the recording sees that message,
 * and it is not counted.
 */
function withOffered(body: Buffer, heeds: readonly string[]): string {
  const request = parsed(body);
  const told = saidIn(request);
  const errand = told.match(ERRAND);
  const whole = told.includes(REST) ? "[rest]\n" : "[alone]\n";
  const part = errand === null ? whole : `[part] ${errand[1]}\n`;
  const lines = offeredIn(body).map((name) => `[offered] ${name}\n`);
  const heard = heeds.length === 0 ? "" : isToldIn(body, heeds) ? "[told]\n" : "[untold]\n";
  const content = [part, heard, ...lines].join("");
  const about = { role: "tool", tool_call_id: "offered", content };
  return JSON.stringify({ ...request, messages: [about, ...(request.messages ?? [])] });
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for await (const piece of request) pieces.push(piece as Buffer);
  return Buffer.concat(pieces);
}

/** What the model reads: the tools first, and then the messages. The other members of a request are for the server. */
function wordsOf(body: Buffer): Buffer {
  const { tools = [], messages = [] } = parsed(body);
  return Buffer.from(JSON.stringify([tools, messages]).slice(0, -2));
}

function cachedOf(words: Buffer, before: readonly Buffer[]): number {
  const same = Math.max(0, ...before.map((one) => sharedBeginning(one, words)));
  const tokens = Math.floor(same / BYTES_PER_TOKEN);
  return tokens < CACHE_LEAST ? 0 : tokens - (tokens % CACHE_BLOCK);
}

function sharedBeginning(one: Buffer, other: Buffer): number {
  const end = Math.min(one.length, other.length);
  let at = 0;
  while (at < end && one[at] === other[at]) at += 1;
  return at;
}

interface Piece {
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: string;
      readonly reasoning_content?: string;
      readonly tool_calls?: readonly {
        readonly function?: { readonly name?: string; readonly arguments?: string };
      }[];
    };
  }[];
}

/** Bytes that the model has written: words, thoughts and calls. */
function writtenIn(stream: string): number {
  return stream
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .flatMap((line) => (JSON.parse(line.slice("data: ".length)) as Piece).choices ?? [])
    .flatMap(({ delta }) => [
      delta?.content ?? "",
      delta?.reasoning_content ?? "",
      ...(delta?.tool_calls ?? []).flatMap((call) => [
        call.function?.name ?? "",
        call.function?.arguments ?? "",
      ]),
    ])
    .reduce((sum, text) => sum + Buffer.byteLength(text), 0);
}

const END = "data: [DONE]\n\n";

/** The counts come in a piece of their own, right before the end. A stream that breaks off has no end, and so no counts. */
function withUsage(stream: string, usage: PlayedUsage): string {
  if (!stream.endsWith(END)) return stream;
  const piece = `data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [], usage })}\n\n`;
  return `${stream.slice(0, -END.length)}${piece}${END}`;
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

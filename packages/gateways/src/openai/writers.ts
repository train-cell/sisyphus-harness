/** The two forms of an answer: one JSON object at the end, or server-sent events while the run works. */
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { sendJson } from "../core/listen.ts";
import type { Ending, Listener } from "./answer.ts";
import type { ApiError } from "./errors.ts";

export interface Writer extends Listener {
  end(ending: Ending): Promise<void>;
  /** True when it could still be said inside of the answer. */
  fail(error: ApiError): boolean;
}

export interface WriterOptions {
  readonly response: ServerResponse;
  readonly created: number;
  readonly headers: Readonly<Record<string, string>>;
}

/** Between two pieces of text, so that each one is a paragraph of its own. */
const BETWEEN = "\n\n";

const choice = (more: object) => [{ index: 0, ...more }];

export class WholeAnswer implements Writer {
  readonly #options: WriterOptions;
  #id = "";
  #model = "";
  readonly #pieces: string[] = [];

  constructor(options: WriterOptions) {
    this.#options = options;
  }

  begins({ id, model }: { readonly id: string; readonly model: string }): void {
    this.#id = id;
    this.#model = model;
  }

  async text(words: string, isNew: boolean): Promise<void> {
    if (isNew) this.#pieces.push("");
    this.#pieces.push((this.#pieces.pop() ?? "") + words);
  }

  async drop(): Promise<void> {
    this.#pieces.pop();
  }

  async end({ reason, tokens }: Ending): Promise<void> {
    const { response, created, headers } = this.#options;
    const message = { role: "assistant", content: this.#pieces.join(BETWEEN), refusal: null };
    const body = {
      id: this.#id,
      object: "chat.completion",
      created,
      model: this.#model,
      choices: choice({ message, logprobs: null, finish_reason: reason }),
      ...(tokens === null ? {} : { usage: tokens }),
    };
    sendJson(response, 200, body, headers);
  }

  fail(): boolean {
    return false;
  }
}

/** A line that says nothing, so that nobody in between takes a run that thinks for one that is dead. Clients pass over it. */
const ALIVE = ": the run works\n\n";
const ALIVE_MS = 15_000;

export class Stream implements Writer {
  readonly #options: WriterOptions;
  readonly #withUsage: boolean;
  #base: object = {};
  #hasText = false;

  constructor(options: WriterOptions, withUsage: boolean) {
    this.#options = options;
    this.#withUsage = withUsage;
  }

  begins({ id, model }: { readonly id: string; readonly model: string }): void {
    const { response, created, headers } = this.#options;
    this.#base = { id, object: "chat.completion.chunk", created, model };
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    });
    const alive = setInterval(() => response.write(ALIVE), ALIVE_MS).unref();
    response.once("close", () => clearInterval(alive));
    response.write(this.#chunk({ role: "assistant", content: "", refusal: null }));
  }

  /** Waits for a caller that reads slowly, so that nothing piles up here. */
  async text(words: string, isNew: boolean): Promise<void> {
    const { response } = this.#options;
    const content = isNew && this.#hasText ? BETWEEN + words : words;
    this.#hasText = true;
    if (response.write(this.#chunk({ content })) || response.destroyed) return;
    const over = new AbortController();
    const { signal } = over;
    await Promise.race([once(response, "drain", { signal }), once(response, "close", { signal })]);
    // The one that did not come would stay at the connection for each piece of a long answer.
    over.abort();
  }

  /** What was sent cannot be taken back, so the text says that it begins again. */
  async drop(again: string): Promise<void> {
    await this.text(again, true);
  }

  async end({ reason, tokens }: Ending): Promise<void> {
    const { response } = this.#options;
    response.write(this.#chunk({}, reason));
    if (this.#withUsage) response.write(event({ ...this.#base, choices: [], usage: tokens }));
    response.end("data: [DONE]\n\n");
  }

  /** The head has said 200 already. The clients read an error out of the stream, and it does not end with DONE. */
  fail(error: ApiError): boolean {
    const { response } = this.#options;
    if (!response.headersSent) return false;
    response.end(event(error.body));
    return true;
  }

  #chunk(delta: object, finish_reason: string | null = null): string {
    const choices = choice({ delta, logprobs: null, finish_reason });
    return event({ ...this.#base, choices, ...(this.#withUsage ? { usage: null } : {}) });
  }
}

const event = (value: object): string => `data: ${JSON.stringify(value)}\n\n`;

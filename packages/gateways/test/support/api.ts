/**
 * The local API as the command `gateway` starts it: a real kernel, a real project, real runs in programs of their own. Only the model is
 * played (stands in: it is a server outside of us, and a test has to know what it says).
 */
import { spawnSync } from "node:child_process";
import { SystemClock } from "@harness/cron";
import { apiPorts } from "../../../cli/src/gateway/api-ports.ts";
import { Workshop } from "../../../cli/test/support/workshop.ts";
import type { Trouble } from "../../src/core/listen.ts";
import { type LocalApiOptions, startLocalApi } from "../../src/openai/server.ts";
import { makeToken } from "../../src/openai/tokens.ts";
import { turn } from "./webhook.ts";

export interface ApiWish {
  readonly mode?: string;
  readonly words?: readonly string[];
  readonly localOnly?: boolean;
  readonly options?: Partial<LocalApiOptions>;
}

export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: an answer is looked at as a client without types sees it
  readonly json: any;
}

export class ApiLab {
  readonly shop: Workshop;
  readonly troubles: Trouble[] = [];
  readonly interrupted = new AbortController();
  token = "";
  url = "";
  port = 0;
  #close: () => Promise<void> = async () => undefined;

  private constructor(shop: Workshop) {
    this.shop = shop;
  }

  /** What the model says, or a scene that sets up more than one. */
  static async open(
    scene: unknown[] | ((shop: Workshop) => Promise<unknown>),
    wish: ApiWish = {},
  ): Promise<ApiLab> {
    const lab = new ApiLab(await Workshop.open());
    if (Array.isArray(scene)) await lab.shop.scene(scene);
    else await scene(lab.shop);
    const { owner } = lab.shop.at;
    await turn(owner, "api", true);
    lab.token = (await makeToken(owner, "δοκιμή")).token;
    await lab.start(wish);
    return lab;
  }

  async start({ mode, words = [], localOnly = false, options = {} }: ApiWish = {}): Promise<void> {
    const { env, root, at } = this.shop;
    const ports = apiPorts({
      ...{ io: { env, interrupted: this.interrupted.signal }, appHome: at.home, system: at.system },
      ...{ root, localOnly, words: [...(mode === undefined ? [] : [`--mode=${mode}`]), ...words] },
    });
    const door = await startLocalApi({
      ...{ kernel: at.system, ports, clock: new SystemClock() },
      note: (trouble) => this.troubles.push(trouble),
      ...options,
    });
    this.url = door.url;
    this.port = door.port;
    this.#close = door.close;
  }

  stop(): Promise<void> {
    const close = this.#close;
    this.#close = async () => undefined;
    return close();
  }

  /** The programs that work on runs of this test. Each is a child of this process for as long as it lives. */
  workers(): number[] {
    const { stdout } = spawnSync("ps", ["-Ao", "pid=,ppid=,args="], {
      encoding: "utf8",
      maxBuffer: 64 << 20,
    });
    return stdout.split("\n").flatMap((line) => {
      const [pid, ppid, ...words] = line.trim().split(/\s+/);
      return ppid === String(process.pid) && words.includes("work-on") ? [Number(pid)] : [];
    });
  }

  /**
   * One that still works would start another kernel as soon as this one is gone. After its last line the first program of a home still writes the
   * compiled code of all its files there: 3 s at a load of 60 (measured), and longer when the disk is busy too. So the net is as wide as the one
   * of the workshop. Nothing else keeps such a program: its loop is empty as soon as the run has ended.
   */
  async close(): Promise<void> {
    await this.stop();
    for (const { run_id, state } of await this.runs())
      if (!["succeeded", "failed", "cancelled", "budget_exhausted"].includes(state))
        await this.shop.at.system.call("run.cancel", { run_id, command_id: `end-${run_id}` });
    for (const until = Date.now() + 60_000; this.workers().length > 0; ) {
      if (Date.now() > until) throw new Error("a program that works on a run does not end");
      await new Promise((done) => setTimeout(done, 50));
    }
    await this.shop.close();
  }

  request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { authorization: `Bearer ${this.token}`, ...init.headers };
    return fetch(`${this.url}${path}`, { ...init, headers });
  }

  chatRequest(body: unknown, init: RequestInit = {}): Promise<Response> {
    const headers = { "content-type": "application/json", ...init.headers };
    return this.request("/v1/chat/completions", {
      ...{ method: "POST", body: JSON.stringify(body) },
      ...init,
      headers,
    });
  }

  async chat(body: unknown): Promise<Answer> {
    const response = await this.chatRequest(body);
    return { status: response.status, headers: response.headers, json: await response.json() };
  }

  /** Every run of the project, the newest first. */
  async runs() {
    return (await this.shop.at.system.call("run.list", { limit: 100 })).runs;
  }

  /** The states of the runs, the oldest first. */
  async states(): Promise<string[]> {
    return (await this.runs()).map(({ state }) => state).reverse();
  }

  async lastRun() {
    const [run] = await this.runs();
    if (run === undefined) throw new Error("there is no run");
    return (await this.shop.at.system.call("run.review", { run_id: run.run_id })).run;
  }
}

/** The events of a stream, as a client reads them. */
// biome-ignore lint/suspicious/noExplicitAny: a client without types sees them so
export function eventsIn(text: string): readonly any[] {
  return text
    .split("\n\n")
    .filter((one) => one.startsWith("data: "))
    .map((one) => one.slice("data: ".length))
    .map((one) => (one === "[DONE]" ? one : JSON.parse(one)));
}

/** What a stream has said, put together. */
export const saidIn = (text: string): string =>
  eventsIn(text)
    .map((one) => one.choices?.[0]?.delta.content ?? "")
    .join("");

/** Reads a stream until these words are in it. The stream stays open. */
export async function readUntil(
  response: Response,
  words: string,
): Promise<ReadableStreamDefaultReader> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  for (let text = ""; !text.includes(words); ) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`the stream ended before "${words}": ${text}`);
    text += decoder.decode(value, { stream: true });
  }
  return reader;
}

export const ask = (content: string, more: object = {}) => ({
  ...{ model: "auto", messages: [{ role: "user", content }] },
  ...more,
});

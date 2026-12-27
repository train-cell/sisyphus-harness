/**
 * A small editor: it starts the real command as a program of its own and speaks the Agent Client Protocol with it, line by line over its pipes.
 * It uses no code of the server and none of the library, so what it reads is what any editor would read.
 */
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

const PROGRAM = join(import.meta.dirname, "../../../src/bin.ts");

type Json = { readonly [name: string]: unknown };
export interface Update {
  readonly sessionUpdate: string;
  readonly toolCallId?: string;
  readonly title?: string;
  readonly status?: string;
  readonly kind?: string;
  readonly content?: unknown;
}
export interface Asked {
  readonly sessionId: string;
  readonly toolCall: Update;
  readonly options: readonly { readonly optionId: string; readonly kind: string }[];
}
/** What the person at this editor does with a question. Undefined: nothing, and the question stays open. */
export type Reader = (question: Asked) => unknown;

export class AcpError extends Error {
  readonly code: number;
  constructor({ code, message }: { code: number; message: string }) {
    super(message);
    this.code = code;
  }
}

export interface Place {
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

// stands in: an editor of a person, which is a program of somebody else with a window on the screen. It speaks the real protocol.
export class Editor {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  /** The exit code, or the signal that has ended the program. */
  readonly gone: Promise<number | string | null>;
  /** All that has come on stdout, line by line. */
  readonly lines: string[] = [];
  readonly updates: Update[] = [];
  readonly asked: Asked[] = [];
  /** Questions that the server has taken back. */
  readonly takenBack: unknown[] = [];
  reads: Reader = () => undefined;
  notes = "";
  #open = "";
  #count = 0;
  readonly #waiting = new Map<
    number,
    { readonly done: (value: Json) => void; readonly failed: (error: Error) => void }
  >();

  constructor({ env, cwd }: Place, words: readonly string[] = []) {
    const { PATH = "", TMPDIR = "" } = process.env;
    this.child = spawn(process.execPath, [PROGRAM, "acp", ...words], {
      env: { PATH, TMPDIR, ...env },
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdin.on("error", () => undefined); // intentionally ignored: the program can end before it has read everything
    this.child.stdout.setEncoding("utf8").on("data", (text: string) => this.#reads(text));
    this.child.stderr.setEncoding("utf8").on("data", (text: string) => {
      this.notes += text;
    });
    this.gone = new Promise((done) =>
      this.child.once("close", (code, signal) => {
        for (const { failed } of this.#waiting.values()) failed(new Error("the program has ended"));
        done(code ?? signal);
      }),
    );
  }

  request(method: string, params: Json): Promise<Json> {
    this.#count += 1;
    const id = this.#count;
    const answer = new Promise<Json>((done, failed) => this.#waiting.set(id, { done, failed }));
    this.send({ jsonrpc: "2.0", id, method, params });
    return answer;
  }

  notify(method: string, params: Json): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  send(message: Json): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async starts(): Promise<Json> {
    return this.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  }

  /** A new conversation in a folder. */
  async opens(cwd: string): Promise<string> {
    const { sessionId } = await this.request("session/new", { cwd, mcpServers: [] });
    return String(sessionId);
  }

  loads(sessionId: string, cwd: string): Promise<Json> {
    return this.request("session/load", { sessionId, cwd, mcpServers: [] });
  }

  async says(sessionId: string, text: string): Promise<string> {
    const prompt = [{ type: "text", text }];
    const { stopReason } = await this.request("session/prompt", { sessionId, prompt });
    return String(stopReason);
  }

  cancels(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  /** The person closes the editor, which waits until its program has gone. */
  closes(): Promise<number | string | null> {
    this.child.stdin.end();
    return this.gone;
  }

  /** The text of all updates of a kind, one after the other. */
  text(kind: string): string {
    return this.updates
      .filter(({ sessionUpdate }) => sessionUpdate === kind)
      .map(({ content }) => String((content as { text?: unknown }).text))
      .join("");
  }

  /** All that was ever shown of a call, the newest last. */
  call(toolCallId: string): Update[] {
    return this.updates.filter((one) => one.toolCallId === toolCallId);
  }

  #reads(text: string): void {
    const lines = (this.#open + text).split("\n");
    this.#open = lines.pop() ?? "";
    for (const line of lines) {
      this.lines.push(line);
      this.#hears(JSON.parse(line) as Json);
    }
  }

  #hears(message: Json): void {
    const { id, method, params, result, error } = message;
    if (method === "session/update") this.updates.push((params as { update: Update }).update);
    else if (method === "session/request_permission") {
      const question = params as unknown as Asked;
      this.asked.push(question);
      const answer = this.reads(question);
      if (answer !== undefined) this.send({ jsonrpc: "2.0", id, ...(answer as Json) });
    } else if (method === "$/cancel_request") this.takenBack.push(params);
    else if (typeof id === "number" && method === undefined) {
      const waiting = this.#waiting.get(id);
      this.#waiting.delete(id);
      if (error === undefined) waiting?.done(result as Json);
      else waiting?.failed(new AcpError(error as { code: number; message: string }));
    }
  }
}

/** The person chooses one of the answers that the editor has, or one that it only pretends to have. */
export const chooses = (optionId: string) => ({
  result: { outcome: { outcome: "selected", optionId } },
});

/** All text in the content of a call. */
export const inside = ({ content }: Update): string =>
  ((content ?? []) as { content: { text: string } }[]).map((one) => one.content.text).join("\n");

/** Waits for something that comes within a minute. */
export async function until<Value>(
  what: string,
  look: () => Value | undefined | false | Promise<Value | undefined | false>,
): Promise<Value> {
  const end = Date.now() + 60_000;
  for (;;) {
    const seen = await look();
    if (seen !== undefined && seen !== false) return seen;
    if (Date.now() > end) throw new Error(`it did not come: ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

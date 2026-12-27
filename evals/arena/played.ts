/**
 * A played model for trying an arm of ours before a real one is asked: `node evals/arena/played.ts --script FILE --log FILE`. It says its
 * address on standard output and works until its standard input is closed.
 *
 * The script has the turns of the model for each task, found by the words of the task, and they begin anew with every attempt. The answers
 * come from the replay server of the test kit. The log gets one line for each request, with the numbers that the server has given: what the
 * Arena writes down has to add up to them.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { parseStrict } from "../../packages/protocol/src/index.ts";
import {
  type Cassette,
  parseCassette,
  type ReplayServer,
  startReplayServer,
} from "../../packages/testkit/src/index.ts";

interface Scene {
  readonly task: string;
  /** Words that stand in the task. */
  readonly words: string;
  readonly cassette: Cassette;
}

interface Asked {
  readonly messages?: readonly { readonly role?: string; readonly content?: unknown }[];
  readonly tools?: readonly { readonly function?: { readonly name?: string } }[];
}

function sceneOf(value: unknown): Scene {
  const { task, words, cassette } = value as { task: string; words: string; cassette: unknown };
  return { task, words, cassette: parseCassette(cassette) };
}

class PlayedModel {
  #replay: ReplayServer;
  readonly #scenes: readonly Scene[];
  readonly #log: string;
  #scene: Scene | null = null;
  #attempt = 0;

  constructor(replay: ReplayServer, scenes: readonly Scene[], log: string) {
    this.#replay = replay;
    this.#scenes = scenes;
    this.#log = log;
  }

  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const body = Buffer.concat(pieces);
    const isAsked = request.method === "POST";
    if (isAsked) this.#begin(JSON.parse(body.toString("utf8")) as Asked);
    const said = await fetch(`${this.#replay.url}${request.url}`, {
      method: request.method ?? "GET",
      headers: { "content-type": "application/json" },
      ...(isAsked ? { body } : {}),
    });
    const text = Buffer.from(await said.arrayBuffer());
    if (isAsked) this.#writeDown(JSON.parse(body.toString("utf8")) as Asked);
    const type = said.headers.get("content-type") ?? "application/json";
    response.writeHead(said.status, { "content-type": type }).end(text);
  }

  /** Nobody has answered yet in the first request of an attempt. */
  #begin({ messages = [] }: Asked): void {
    if (messages.some(({ role }) => role === "assistant")) return;
    const text = JSON.stringify(messages.filter(({ role }) => role === "user"));
    const words = ({ words }: Scene) => JSON.stringify(words).slice(1, -1);
    this.#scene = this.#scenes.find((scene) => text.includes(words(scene))) ?? null;
    if (this.#scene === null) throw new Error("no scene has the words of this task");
    this.#attempt += 1;
    this.#replay = this.#replay.goOn(this.#scene.cassette);
  }

  #writeDown({ tools = [] }: Asked): void {
    const { player } = this.#replay;
    const [task, turn] = [this.#scene?.task, player.requests.at(-1)?.turnIndex ?? null];
    const counts = this.#scene?.cassette.turns.find(({ index }) => index === turn)?.usage?.counts;
    const offered = tools.map(({ function: one }) => one?.name ?? "");
    const line = { attempt: this.#attempt, task, turn, offered, counts: counts ?? null };
    appendFileSync(this.#log, `${JSON.stringify(line)}\n`);
  }
}

const { values } = parseArgs({ options: { script: { type: "string" }, log: { type: "string" } } });
const { script, log } = values;
if (script === undefined || log === undefined) throw new Error("say --script FILE --log FILE");
const scenes = (parseStrict(readFileSync(script, "utf8")) as unknown as unknown[]).map(sceneOf);
const [first] = scenes;
if (first === undefined) throw new Error("the script has no task");
const replay = await startReplayServer(first.cassette);
const model = new PlayedModel(replay, scenes, log);
const server = createServer((request, response) => {
  model.answer(request, response).catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: String(error) } }));
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
process.stdout.write(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1\n`);
process.stdin.resume().on("end", () => {
  server.closeAllConnections();
  server.close();
  void replay.close();
});

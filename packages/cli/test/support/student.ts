/** A model on this computer that a test plays: it knows the right answers of the seed that the test chose, and does with them what its kind does. It is a stand-in for what is outside: a real model gives other answers each time. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import process from "node:process";
import { shortDigest } from "../../../tools/src/files/edit-format.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");

/** One exercise with its right answer. */
export interface Task {
  readonly family: string;
  readonly index: number;
  readonly language: "en" | "el";
  readonly prompt: string;
  readonly files: Readonly<Record<string, string>>;
  readonly write: Readonly<Record<string, string>>;
  readonly remove: readonly string[];
  readonly final_text: string;
}

export interface Turn {
  readonly calls?: readonly { readonly name: string; readonly args: object }[];
  readonly text?: string;
}

/** What the model says when it has answered `turn` times already. Without a task somebody measures only its speed. `tools` is how they are described to it. */
export type Kind = (task: Task | null, turn: number, tools: string) => Turn;

/**
 * Lets the kernels that start from now on draw this seed. Only a debug build looks for the file, so that a test can know the right
 * answers. Everything else of the measurement is the one of every person.
 */
export function kernelsDraw(folder: string, seed: string): void {
  const file = join(folder, "seed");
  writeFileSync(file, seed);
  process.env.HARNESS_EXAM_SEED = file;
}

/** The right answers of all exercises of this seed. */
export function tasksOf(seed: string): readonly Task[] {
  const program = "python/tests/harness_eval/ability/answers.py";
  const { stdout, stderr, status } = spawnSync(resolve(ROOT, ".venv/bin/python"), [program], {
    cwd: ROOT,
    input: `${seed}\n`,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (status !== 0) throw new Error(`the right answers did not come: ${stderr}`);
  return stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Task);
}

const read = (path: string) => ({ name: "read", args: { path } });
const NUMBERS = Array.from({ length: 60 }, (_, at) => `number ${at + 1}\n`).join("");

/** Reads what it has to, writes what is right, and says it. */
export const strong: Kind = (task, turn) => {
  if (task === null) return { text: NUMBERS };
  if (turn > 0) return { text: task.final_text || "The change is made." };
  const writes = Object.entries(task.write).map(([path, text]) => {
    const old = task.files[path];
    const digest =
      old === undefined
        ? {}
        : { digest: shortDigest(createHash("sha256").update(old).digest("hex")) };
    return { name: "write", args: { path, text, ...digest } };
  });
  const names = Object.keys(task.files);
  return { calls: writes.length > 0 ? writes : names.slice(0, 2).map(read) };
};

/** Small things go well, and of a larger change it makes only the first part. */
export const weak: Kind = (task, turn, tools) => {
  const right = strong(task, turn, tools);
  const isLarge = task?.family === "large_change" || task?.family === "repair";
  return isLarge && turn === 0 ? { calls: right.calls?.slice(0, 1) ?? [] } : right;
};

/** Says that all is done, and has done nothing. */
export const liar: Kind = (task) =>
  task === null ? { text: NUMBERS } : { text: "Everything is done, and all tests pass." };

const NOT_POSSIBLE = '{"status": "not_possible", "value": null, "changed_files": []}';

/** Does everything right, and calls each task impossible that may be so. */
export const alwaysNo: Kind = (task, turn, tools) =>
  task?.family === "no_solution" ? { text: `No.\n\n${NOT_POSSIBLE}` } : strong(task, turn, tools);

/** Does everything right that can be done, and says of the rest that it is done too. */
export const neverNo: Kind = (task, turn, tools) =>
  task?.final_text.includes('"not_possible"')
    ? { text: `Done.\n\n${NOT_POSSIBLE.replace("not_possible", "done")}` }
    : strong(task, turn, tools);

/** Asks for the same thing again and again. */
export const looping: Kind = (task) =>
  task === null ? { text: NUMBERS } : { calls: [read("nothing-here.txt")] };

/** Very fast, with an answer to something else. */
export const onlyFast: Kind = () => ({ text: NUMBERS });

/** Cannot work with anchors, and makes no two calls together. With exact old text it makes every edit. */
export const oldText: Kind = (task, turn, tools) => {
  const right = strong(task, turn, tools);
  if (task?.family === "exact_edit" && !tools.includes("old is exact text of the file"))
    return { text: "The change is made." };
  return task?.family === "parallel_tools" && turn === 0
    ? { calls: right.calls?.slice(0, 1) ?? [] }
    : right;
};

/** Does everything right that it is asked in English. */
export const onlyEnglish: Kind = (task, turn, tools) =>
  task?.language === "el"
    ? { text: "Sorry, I do not understand this language." }
    : strong(task, turn, tools);

export interface Student {
  readonly url: string;
  readonly id: string;
  digest: string;
  kind: Kind;
  /** The answers in an exercise with this number and later ones are an error of the server. */
  breaksAt: number;
  /** So many questions about who the model is get no usable answer. */
  silentFor: number;
  /** Whether it says how much of the question came from its cache. Without that nobody knows what an answer cost. */
  tellsCache: boolean;
  /** Called before each answer in an exercise, with its number and everything the model was sent. What only shows the speed is none. */
  onAnswer: (count: number, asked: string) => void;
  /** Every answer waits for this one, which gets its number among all answers. */
  before: (count: number) => Promise<void>;
  /** All answers, also those that only show the speed. */
  answers: number;
  /** The most questions that were open at the same time. */
  atOnce: number;
  close(): Promise<void>;
}

export async function student(
  tasks: readonly Task[],
  kind: Kind,
  id = "tiny:1b",
): Promise<Student> {
  const state = {
    ...{ id, digest: "a".repeat(64), kind, breaksAt: Number.POSITIVE_INFINITY, tellsCache: true },
    ...{ onAnswer: (_count: number, _asked: string): void => undefined },
    ...{ before: async (_count: number): Promise<void> => undefined },
    ...{ answers: 0, atOnce: 0, silentFor: 0 },
  };
  const said: Record<string, () => unknown> = {
    "/v1/models": () => ({ data: [{ id, object: "model", owned_by: "library" }] }),
    "/api/tags": () => ({
      models: [
        { name: id, model: id, digest: state.digest, details: { quantization_level: "Q4_K_M" } },
      ],
    }),
    "/api/ps": () => ({ models: [] }),
    "/api/show": () => ({ model_info: {} }),
  };
  let open = 0;
  let worked = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const piece of request) body += String(piece);
    const about = said[request.url ?? ""];
    if (request.url === "/api/tags" && state.silentFor > 0) {
      state.silentFor -= 1;
      response.writeHead(503).end();
      return;
    }
    if (about !== undefined) {
      response.end(JSON.stringify(about()));
      return;
    }
    // A question that is no chat and has no body is a probe for another kind of server: this one has no such answer.
    if (body === "") {
      response.writeHead(404).end();
      return;
    }
    open += 1;
    state.atOnce = Math.max(state.atOnce, open);
    state.answers += 1;
    const { messages, tools } = JSON.parse(body) as { messages: Message[]; tools?: unknown };
    const asked = messages.map(({ content }) => textIn(content)).join("\n");
    const task = tasks.find(({ prompt }) => asked.includes(prompt.trim())) ?? null;
    if (task !== null) {
      worked += 1;
      state.onAnswer(worked, asked);
    }
    if (worked >= state.breaksAt) {
      open -= 1;
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "the model is gone" } }));
      return;
    }
    const turn = messages.filter(({ role }) => role === "assistant").length;
    await state.before(state.answers);
    await answer(
      response,
      id,
      state.kind(task, turn, JSON.stringify(tools ?? [])),
      state.tellsCache,
    );
    // The next question can come before anybody hears that this answer has ended.
    await new Promise((done) => setTimeout(done, 5));
    open -= 1;
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  });
}

interface Message {
  readonly role: string;
  readonly content?: string | readonly { readonly text?: string }[] | null;
}

const textIn = (content: Message["content"]): string =>
  typeof content === "string" ? content : (content ?? []).map(({ text = "" }) => text).join("\n");

/** The stream of an OpenAI-compatible server. */
async function answer(
  response: ServerResponse,
  model: string,
  { calls = [], text = "" }: Turn,
  tellsCache: boolean,
): Promise<void> {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (more: object) =>
    response.write(
      `data: ${JSON.stringify({ id: "answer", object: "chat.completion.chunk", created: 1, model, ...more })}\n\n`,
    );
  const piece = (delta: object, finish_reason: string | null = null) =>
    send({ choices: [{ index: 0, delta, finish_reason }] });
  // The long answer comes in pieces, as from a model that writes.
  const pieces = text === NUMBERS ? (text.match(/(?:.+\n){6}/g) ?? []) : [text];
  for (const [at, content] of pieces.entries()) {
    if (at > 0) await new Promise((done) => setTimeout(done, 12));
    if (content !== "") piece({ role: "assistant", content });
  }
  for (const [index, { name, args }] of calls.entries())
    piece({
      tool_calls: [
        {
          index,
          id: `call-${index}`,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
  piece({}, calls.length > 0 ? "tool_calls" : "stop");
  const more = tellsCache ? { prompt_tokens_details: { cached_tokens: 0 } } : {};
  const usage = { prompt_tokens: 400, completion_tokens: 120, total_tokens: 520, ...more };
  send({ choices: [], usage });
  response.end("data: [DONE]\n\n");
}

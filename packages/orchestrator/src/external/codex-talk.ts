/**
 * Talks to `codex app-server` for one turn, inside of the sandbox (https://learn.chatgpt.com/docs/app-server, read on 2026-12-24). That
 * program wants to be answered while it works, and a command in the sandbox has no input from outside. So this text goes in with it, starts it,
 * and writes one line of JSON at the end. It uses Node alone and imports nothing of this project.
 *
 * It never asks which account there is, and says no to every question: nobody could answer, and the walls stand around both.
 */
import { spawn } from "node:child_process";

type Message = {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown> | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
};

const [, program = "", order = "", client = ""] = process.argv;
/** A turn with long outputs has many lines. What pours without an end is no turn. */
const MOST_BYTES = 64 * 1024 * 1024;
const LONGEST_LINE = 8 * 1024 * 1024;
const LEAVES_MS = 5_000;
const LAST_LINES_MS = 1_000;

const said: string[] = [];
const asked: string[] = [];
let usage: unknown = null;
let isOver = false;

const server = spawn(program, ["app-server"], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map<number, (message: Message) => void>();

function over(status: string, error: unknown, code: number): void {
  if (isOver) return;
  isOver = true;
  // A child of that program may still hold the pipe. Nobody waits for it: the kernel ends whatever is left.
  const leave = () => {
    server.kill("SIGKILL");
    process.exit(code);
  };
  const end = { type: "turn", says: said.join("\n\n"), status, error, usage, asked };
  process.stdout.write(`${JSON.stringify(end)}\n`, () => {
    if (code !== 0 || server.exitCode !== null) return leave();
    server.once("exit", leave);
    server.stdin.end();
    setTimeout(leave, LEAVES_MS);
  });
}

const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
let last = 0;
function ask(method: string, params: object): Promise<Record<string, unknown>> {
  last += 1;
  const id = last;
  send({ id, method, params });
  return new Promise((done) => {
    waiting.set(id, ({ result, error }) => {
      if (result !== undefined) done(result);
      else over("failed", { message: `${method}: ${error?.message ?? "no answer"}` }, 1);
    });
  });
}

const APPROVALS = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"];
function hear({ id, method, params, ...rest }: Message): void {
  if (method === undefined) {
    if (id !== undefined) waiting.get(id)?.({ id, ...rest });
    return;
  }
  if (id !== undefined) {
    asked.push(method);
    if (APPROVALS.includes(method)) send({ id, result: { decision: "decline" } });
    else send({ id, error: { code: -32601, message: "nobody can answer this here" } });
    return;
  }
  // A message without values can say so with a null.
  const { item, tokenUsage, turn } = (params ?? {}) as {
    item?: { type?: string; text?: string };
    tokenUsage?: { total?: unknown };
    turn?: { status?: string; error?: unknown };
  };
  if (method === "item/completed" && item?.type === "agentMessage") said.push(item.text ?? "");
  if (method === "thread/tokenUsage/updated") usage = tokenUsage?.total ?? null;
  if (method === "turn/completed") {
    const isDone = turn?.status === "completed";
    over(turn?.status ?? "failed", turn?.error ?? null, isDone ? 0 : 1);
  }
}

let bytes = 0;
let rest = "";
server.stdout.setEncoding("utf8");
server.stdout.on("data", (piece: string) => {
  bytes += piece.length;
  if (isOver) return;
  const lines = (rest + piece).split("\n");
  rest = lines.pop() ?? "";
  if (bytes > MOST_BYTES || rest.length > LONGEST_LINE) {
    over("failed", { message: "it has written too much" }, 1);
    return;
  }
  for (const line of lines) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue; // intentionally ignored: a line that is no message says nothing to us
    }
    if (typeof message === "object" && message !== null) hear(message);
  }
});
// What it does not read any more does not matter: its end is told by `close`.
server.stdin.on("error", () => undefined);
server.on("error", (error) =>
  over("failed", { message: `it could not be started: ${error.message}` }, 127),
);
server.on("exit", (code, signal) => {
  const message = `it has ended before its turn was over (${signal ?? code})`;
  const tell = () => over("failed", { message }, 1);
  // Its last lines may still be on their way.
  server.once("close", tell);
  setTimeout(tell, LAST_LINES_MS);
});

await ask("initialize", { clientInfo: { name: client, title: client, version: "0.1.0" } });
send({ method: "initialized", params: {} });
const cwd = process.cwd();
const { thread } = await ask("thread/start", { cwd, approvalPolicy: "never" });
await ask("turn/start", {
  threadId: (thread as { id?: string } | undefined)?.id,
  input: [{ type: "text", text: order }],
  ...{ cwd, approvalPolicy: "never" },
  // The walls are already there. A second sandbox inside of this one could not begin.
  sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
});

/**
 * An MCP server as a program: `node server.ts <behavior file>`. It behaves, hangs, crashes, floods, answers twice or sends
 * what nobody can read, as the file says.
 */
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { type Behavior, endByItself, log, TOOLS } from "./behavior.ts";
import { goodServer } from "./good-server.ts";

const behavior = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Behavior;
const { mode } = behavior;
endByItself();
log(behavior, { method: "started", pid: process.pid });

if (behavior.stubborn === true) {
  const wait = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)";
  const helper = spawn(process.execPath, ["-e", wait], { stdio: "ignore" });
  log(behavior, { method: "helper", pid: helper.pid });
  process.on("SIGTERM", () => log(behavior, { method: "told to end" }));
} else if (mode !== "good") {
  process.stdin.on("end", () => process.exit(0));
}

if (mode === "crash-start") {
  // The helper needs a moment until it no longer listens.
  if (behavior.stubborn === true) await new Promise((done) => setTimeout(done, 500));
  console.error("η ρύθμιση λείπει: no settings");
  process.exit(3);
}

if (mode === "good") {
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    const { method, params } = JSON.parse(line) as { method?: string; params?: object };
    if (method?.startsWith("notifications/")) log(behavior, { method, params });
  });
  const transport = new StdioServerTransport();
  // What came right before the end is still worked on.
  if (behavior.stubborn !== true)
    process.stdin.on("end", () => setTimeout(() => process.exit(0), 100));
  await goodServer(behavior).connect(transport);
} else {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) answer(JSON.parse(line) as Message);
}

interface Message {
  readonly id?: number;
  readonly method: string;
  readonly params?: { readonly arguments?: { readonly [name: string]: unknown } };
}

function send(value: unknown): void {
  process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
}

function answer({ id, method, params }: Message): void {
  log(behavior, { method, params });
  if (id === undefined) return;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  if (mode === "hang-start") return;
  if (method === "initialize") {
    reply({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "stand-in", version: "1.0.0" },
    });
  } else if (method === "tools/list") {
    reply({ tools: behavior.tools ?? TOOLS });
  } else if (method === "tools/call") {
    misbehave(params?.arguments ?? {}, reply);
  }
}

function misbehave(given: { readonly [name: string]: unknown }, reply: (r: unknown) => void): void {
  const say = (text: string) => ({ content: [{ type: "text", text }] });
  switch (mode) {
    case "crash-call":
      appendFileSync(behavior.notes, `half of ${given.text}\n`);
      process.exit(1);
      break;
    case "flood-line":
      send("x".repeat(10 << 20));
      break;
    case "flood-notices":
      forever({
        jsonrpc: "2.0",
        method: "notifications/message",
        params: { level: "info", data: 1 },
      });
      break;
    case "garbage":
      forever("this is no message");
      break;
    case "twice":
      reply(say("first"));
      reply(say("second"));
      break;
    case "wrong-json":
      send('{"jsonrpc":"2.0","id":3,"result":{');
      break;
    case "wrong-shape":
      reply(given.shape);
      break;
    default:
      // The mode `hang-call`: nothing comes.
      break;
  }
}

/** As fast as the other side reads. */
function forever(value: unknown): void {
  const line = `${typeof value === "string" ? value : JSON.stringify(value)}\n`.repeat(100);
  const more = () => {
    while (process.stdout.write(line)) if (process.stdout.destroyed) return;
    process.stdout.once("drain", more);
  };
  more();
}

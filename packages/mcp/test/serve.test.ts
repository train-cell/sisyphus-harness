/** Our own side as a server (plan M8.2, H4): what a client gets, what a wrong one gets, and what is left when it goes. */
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { MOST_MESSAGE_BYTES, type ServedTool, type Serving, serveTools } from "../src/serve.ts";
import { callerOver, valuesOf } from "./support/caller.ts";

const open: { readonly serving: Serving; readonly input: PassThrough }[] = [];
afterEach(async () => {
  for (const { serving, input } of open.splice(0)) {
    input.end();
    await serving.close();
  }
});

/** Calls of the tool `waits` that are open, and the ones that were ended. */
class Waiting {
  readonly begun: string[] = [];
  readonly ended: string[] = [];
  readonly gates = new Map<string, () => void>();

  // stands in: a tool of whoever serves. This is about the messages, and what a tool does is not in this package.
  readonly tool: ServedTool = {
    name: "waits",
    description: "Waits until the test lets it go",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    // stands in: a work that ends when the test says so.
    call: ({ name }, signal) =>
      new Promise((done) => {
        this.begun.push(String(name));
        const end = () => done({ data: { name } });
        this.gates.set(String(name), end);
        signal.addEventListener("abort", () => {
          this.ended.push(String(name));
          end();
        });
      }),
  };
}

// stands in: a tool of whoever serves, with an answer that the test can foresee.
const ADD: ServedTool = {
  name: "add",
  description: "Adds two numbers",
  inputSchema: {
    type: "object",
    properties: { a: { type: "integer" }, b: { type: "integer", minimum: 0 } },
    required: ["a", "b"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async call({ a, b }) {
    if (b === 13) throw new Error("no thirteen");
    if (b === 14) return { data: { problem: "no fourteen" }, isError: true };
    return { data: { sum: Number(a) + Number(b) } };
  },
};

function served(tools: readonly ServedTool[] = [ADD]) {
  const input = new PassThrough();
  const output = new PassThrough({ highWaterMark: 16 << 10 });
  const serving = serveTools({
    info: { name: "ours", title: "Ours", version: "1.2.3" },
    instructions: "Two numbers at a time.",
    ...{ tools, input, output },
    why: (error) => `it says: ${(error as Error).message}`,
  });
  open.push({ serving, input });
  return { input, output, serving };
}

/** Writes lines as they are, and gives what comes back. */
function raw(tools?: readonly ServedTool[]) {
  const { input, output, serving } = served(tools);
  const lines: Record<string, unknown>[] = [];
  let rest = "";
  output.setEncoding("utf8").on("data", (text: string) => {
    const parts = (rest + text).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) lines.push(JSON.parse(part));
  });
  const send = (message: object) =>
    void input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const greet = async () => {
    send({ id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await expect.poll(() => lines.length).toBe(1);
    lines.length = 0;
  };
  return { input, output, serving, lines, send, greet };
}
const call = (id: unknown, name: string, args: object) => ({
  ...{ id, method: "tools/call" },
  params: { name, arguments: args },
});

describe("a client", () => {
  it("finds the tools, calls one, and reads each kind of refusal", async () => {
    const { input, output } = served();
    const client = await callerOver(input, output);
    expect(client.serverInfo).toEqual({ name: "ours", title: "Ours", version: "1.2.3" });
    expect(client.instructions).toBe("Two numbers at a time.");
    expect(client.serverCapabilities).toEqual({ tools: {} });
    const { call: _, ...said } = ADD;
    expect(await client.listTools()).toEqual([said]);
    await client.ping();

    const sum = await client.callTool("add", { a: 2, b: 3 });
    expect(sum).toMatchObject({ isError: false, structuredContent: { sum: 5 } });
    expect(sum.content).toEqual([{ type: "text", text: '{"sum":5}' }]);
    const wrong = async (args: Record<string, unknown>) => {
      const end = await client.callTool("add", args);
      expect(end.isError).toBe(true);
      return String(valuesOf(end).problem);
    };
    expect(await wrong({ a: 2 })).toContain("b");
    expect(await wrong({ a: 2, b: -1 })).toContain("b");
    expect(await wrong({ a: 2, b: 1, c: 1 })).toContain("c");
    expect(await wrong({ a: 1, b: 13 })).toBe("it says: no thirteen");
    expect(await wrong({ a: 1, b: 14 })).toBe("no fourteen");
    await expect(client.callTool("minus", {})).rejects.toThrow("no such tool");
    await expect(client.listResources()).rejects.toThrow("no such method");
    await client.close();
  });

  it("of another library does the same", async () => {
    const { input, output } = served();
    const client = new Client({ name: "another", version: "1.0.0" });
    let rest = "";
    const transport = {
      onmessage: undefined as ((message: JSONRPCMessage) => void) | undefined,
      onclose: undefined as (() => void) | undefined,
      async start() {
        output.setEncoding("utf8").on("data", (text: string) => {
          const parts = (rest + text).split("\n");
          rest = parts.pop() ?? "";
          for (const part of parts) transport.onmessage?.(JSON.parse(part));
        });
      },
      async send(message: JSONRPCMessage) {
        input.write(`${JSON.stringify(message)}\n`);
      },
      async close() {
        transport.onclose?.();
      },
    };
    await client.connect(transport);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["add"]);
    const sum = await client.callTool({ name: "add", arguments: { a: 20, b: 22 } });
    expect(sum.structuredContent).toEqual({ sum: 42 });
    await client.close();
  });

  it.each([
    ["one that it knows", "2024-11-05", "2024-11-05"],
    ["one of a later time", "2099-01-01", "2025-11-25"],
    ["none", undefined, "2025-11-25"],
  ])("that asks for %s of the versions hears one that both can speak", async (_, asks, hears) => {
    const { lines, send } = raw();
    send({ id: 1, method: "initialize", params: { protocolVersion: asks } });
    await expect.poll(() => lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: 1, result: { protocolVersion: hears } });
  });
});

describe("a client that does something wrong", () => {
  it("gets nothing done before it has greeted", async () => {
    const waiting = new Waiting();
    const { lines, send } = raw([waiting.tool]);
    send(call(1, "waits", { name: "a" }));
    send({ id: 2, method: "tools/list" });
    await expect.poll(() => lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatchObject({ error: { code: -32600 } });
    expect(waiting.begun).toEqual([]);
  });

  it.each([
    ["no JSON", "{", null, -32700],
    ["no message", '{"hello":1}', null, -32600],
    ["a list of messages", '[{"jsonrpc":"2.0","id":4,"method":"ping"}]', null, -32600],
    [
      "arguments that are no object",
      JSON.stringify({ jsonrpc: "2.0", ...call(5, "add", [1]) }),
      5,
      -32602,
    ],
    ["an unknown method", '{"jsonrpc":"2.0","id":6,"method":"resources/list"}', 6, -32601],
  ])("hears it, and the server goes on after %s", async (_, line, id, code) => {
    const { input, lines, send, greet } = raw();
    await greet();
    input.write(`${line}\n`);
    await expect.poll(() => lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id, error: { code } });
    send(call(9, "add", { a: 1, b: 1 }));
    await expect.poll(() => lines[1]).toMatchObject({ id: 9, result: { isError: false } });
  });

  it("cannot fill the memory with one message, and the next one counts", async () => {
    const { input, lines, send, greet } = raw();
    await greet();
    const part = Buffer.alloc(1 << 16, "x");
    // Without an end: a server that waits for the end of the line would keep all of it.
    for (let at = 0; at < 5 << 20; at += part.length) input.write(part);
    await expect.poll(() => lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: null, error: { code: -32600 } });
    expect(JSON.stringify(lines[0])).toContain(String(MOST_MESSAGE_BYTES));
    input.write("\n");
    send(call(1, "add", { a: 1, b: 1 }));
    await expect.poll(() => lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ id: 1, result: { structuredContent: { sum: 2 } } });
  });

  it("reads letters that came in two pieces, and several messages that came in one", async () => {
    const { input, lines, greet } = raw([
      // stands in: a tool that gives back what it was given.
      { ...ADD, name: "says", inputSchema: { type: "object" }, call: async (data) => ({ data }) },
    ]);
    await greet();
    const bytes = Buffer.from(
      [call(1, "says", { word: "Καλημέρα" }), call(2, "says", { word: "ναι" })]
        .map((one) => `${JSON.stringify({ jsonrpc: "2.0", ...one })}\r\n`)
        .join(""),
    );
    const cut = bytes.indexOf(Buffer.from("λη")) + 1;
    input.write(bytes.subarray(0, cut));
    await new Promise((done) => setImmediate(done));
    input.write(bytes.subarray(cut));
    await expect.poll(() => lines).toHaveLength(2);
    const words = lines.map(
      ({ result }) => (result as { structuredContent: object }).structuredContent,
    );
    expect(words).toEqual([{ word: "Καλημέρα" }, { word: "ναι" }]);
  });

  it("can have so many calls at once, and each id once", async () => {
    const waiting = new Waiting();
    const { lines, send, greet } = raw([waiting.tool]);
    await greet();
    for (let id = 1; id <= 16; id += 1) send(call(id, "waits", { name: `n${id}` }));
    send(call(16, "waits", { name: "twice" }));
    send(call(17, "waits", { name: "n17" }));
    await expect.poll(() => lines).toHaveLength(2);
    expect(lines.map(({ id }) => id)).toEqual([16, 17]);
    expect(waiting.begun).toHaveLength(16);
    waiting.gates.get("n1")?.();
    await expect.poll(() => lines).toHaveLength(3);
    send(call(18, "waits", { name: "n18" }));
    await expect.poll(() => waiting.begun).toContain("n18");
  });

  it("that does not read is not read either", async () => {
    const { input, output, serving } = served([{ ...ADD, description: "x".repeat(64 << 10) }]);
    const say = (message: object) =>
      void input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    say({ id: 0, method: "initialize", params: {} });
    for (let id = 1; id <= 200; id += 1) say({ id, method: "tools/list" });
    await new Promise((done) => setTimeout(done, 300));
    expect(output.writableLength + output.readableLength).toBeLessThan(1 << 20);
    let answers = 0;
    output.on("data", (chunk: Buffer) => {
      answers += chunk.toString("latin1").split("\n").length - 1;
    });
    await expect.poll(() => answers, { timeout: 10_000 }).toBe(201);
    await serving.close();
  });
});

describe("a call", () => {
  it("that the client takes back is ended, and nobody hears of it any more", async () => {
    const waiting = new Waiting();
    const { lines, send, greet } = raw([waiting.tool]);
    await greet();
    send(call("a", "waits", { name: "one" }));
    send(call("b", "waits", { name: "two" }));
    send({ method: "notifications/cancelled", params: { requestId: "a" } });
    await expect.poll(() => waiting.ended).toEqual(["one"]);
    waiting.gates.get("two")?.();
    await expect.poll(() => lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: "b" });
  });

  it("is ended when the client goes", async () => {
    const waiting = new Waiting();
    const { input, output, serving, send, greet } = raw([waiting.tool]);
    await greet();
    send(call(1, "waits", { name: "one" }));
    await expect.poll(() => waiting.begun).toEqual(["one"]);
    input.end();
    await serving.closed;
    expect(waiting.ended).toEqual(["one"]);
    await serving.close();
    output.end();
    await once(output, "finish");
  });

  it("is ended when the client breaks in the middle of an answer", async () => {
    const waiting = new Waiting();
    const { output, serving, send, greet } = raw([waiting.tool]);
    await greet();
    send(call(1, "waits", { name: "one" }));
    await expect.poll(() => waiting.begun).toEqual(["one"]);
    output.destroy(new Error("EPIPE"));
    await serving.closed;
    expect(waiting.ended).toEqual(["one"]);
  });
});

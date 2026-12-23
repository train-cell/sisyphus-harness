/**
 * An MCP server over HTTP as a program: `node http-server.ts <behavior file>`. It takes a free port of this computer, writes
 * its number, and ends when its input closes.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type Behavior, endByItself, log, pour, TOOLS } from "./behavior.ts";
import { goodServer } from "./good-server.ts";

const behavior = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Behavior;
endByItself();
process.stdin.on("end", () => process.exit(0)).resume();

const sessions = new Map<string, StreamableHTTPServerTransport>();

const server = createServer((request, response) => {
  void handle(request, response);
});
server.listen(0, "127.0.0.1", () => {
  console.log((server.address() as AddressInfo).port);
});

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const pieces: Buffer[] = [];
  for await (const piece of request) pieces.push(piece as Buffer);
  const raw = Buffer.concat(pieces).toString("utf8");
  const body = raw === "" ? undefined : (JSON.parse(raw) as Message);
  log(behavior, {
    http: request.method,
    method: body?.method,
    params: body?.params,
    headers: request.headers,
  });
  if (behavior.mode === "good") return good(request, response, body);
  if (request.method === "GET" && ["flood-comments", "reconnect"].includes(behavior.mode)) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (behavior.mode === "reconnect") response.end("retry: 0\nid: 1\ndata:\n\n");
    else pour(response, ": x\n");
    return;
  }
  if (request.method !== "POST" || body?.id === undefined) {
    response.writeHead(request.method === "POST" ? 202 : 405).end();
    return;
  }
  const reply = (result: unknown) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  };
  if (body.method === "initialize")
    reply({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "stand-in", version: "1.0.0" },
    });
  else if (body.method === "tools/list") reply({ tools: behavior.tools ?? TOOLS });
  else misbehave(response);
}

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: unknown;
}

async function good(
  request: IncomingMessage,
  response: ServerResponse,
  body: Message | undefined,
): Promise<void> {
  const id = request.headers["mcp-session-id"];
  let transport = typeof id === "string" ? sessions.get(id) : undefined;
  if (transport === undefined) {
    if (body?.method !== "initialize") {
      response.writeHead(404).end();
      return;
    }
    const made = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (session) => void sessions.set(session, made),
    });
    transport = made;
    await goodServer(behavior).connect(made as never);
  }
  await transport.handleRequest(request, response, body);
}

function misbehave(response: ServerResponse): void {
  switch (behavior.mode) {
    case "status-500":
      response.writeHead(500).end("σφάλμα inside");
      break;
    case "status-401":
      response.writeHead(401, { "www-authenticate": "Bearer" }).end();
      break;
    case "redirect":
      response.writeHead(307, { location: "http://127.0.0.1:1/other" }).end();
      break;
    case "cut-stream":
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"jsonrpc":"2.0","id"');
      setTimeout(() => response.destroy(), 20);
      break;
    case "wrong-json":
      response.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":');
      break;
    case "flood-line":
      response.writeHead(200, { "content-type": "application/json" });
      response.end(`"${"x".repeat(10 << 20)}"`);
      break;
    default:
      // The mode `hang-call`: nothing comes.
      break;
  }
}

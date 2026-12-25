/**
 * A scripted stand-in for the kernel's socket. It speaks the handshake and then answers each request the way its
 * script says, so that the client's behavior on bad lines, late answers and lost connections can be tested
 * without the real binary. The Python tests have the same scripts (python/tests/harness_protocol/client_support.py).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { sample } from "./samples.ts";

export type Script =
  | "plain"
  | "half_line"
  | "garbage"
  | "two_answers"
  | "unknown_id"
  | "slow_first"
  | "too_large"
  | "bad_answer"
  | "drop_write"
  | "drop_once_write"
  | "drop_shutdown"
  | "reply_too_large"
  | "silent"
  | "notify"
  | "stale_lease"
  | "needs_review";

/** What a custom hook sees: the request, the connection number (from 1) and how it may answer. */
export interface Hook {
  readonly request: Request;
  readonly connection: number;
  /** The count of earlier requests of this method on any connection. */
  readonly count: number;
  write(text: string): void;
  /** Writes a notification on this connection at any time, for a live subscription. */
  notify(method: string, params: object): void;
  /** Closes the connection after the pending writes. */
  close(): void;
}
export type Custom = (hook: Hook) => boolean;

export interface FakeKernel {
  /** Requests seen per method, the handshake excluded. */
  readonly seen: Map<string, number>;
  close(): Promise<void>;
}

export interface Request {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

const FOUR_MIB = 4 << 20;
/** A run token has the form v1.<hex payload>.<hex mac>; the fake does not check the mac. */
const RUN_TOKEN = /^v1\.[0-9a-f]+\.[0-9a-f]{64}$/;
const BLOB_TEXT_BYTES = 5 << 20;

/** The command ID of a request, when it has one. */
const commandIdOf = (request: Request): unknown =>
  (request.params as { readonly command_id?: unknown } | undefined)?.command_id;

const reply = (id: string, result: unknown): string =>
  `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`;

export const failure = (id: string | null, code: number, data: string, details?: unknown): string =>
  `${JSON.stringify({
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message: "fake failure",
      data: { code: data, retry: "never", details: details ?? {} },
    },
  })}\n`;

/** The full answer that a reply too large is kept as: its digest is what the failure names. */
function bigAnswer(): Buffer {
  const text = "x".repeat(BLOB_TEXT_BYTES);
  const event = {
    schema_version: "1.0.0",
    run_id: "run-big",
    session_id: "sess-7",
    run_seq: 1,
    ts_utc: "2026-12-23T10:00:00Z",
    event_type: "status",
    payload: { text },
  };
  return Buffer.from(
    reply("blob", { run_id: "run-big", events: [event], last_seq: 1, head_seq: 1 }),
    "utf8",
  );
}

/**
 * Starts the fake at `<home>/run/kernel.sock`. The owner token file must already exist there.
 * stands in: a kernel that breaks its own protocol or dies at one exact moment, which ours does not do.
 */
export async function startFakeKernel(
  home: string,
  script: Script,
  custom?: Custom,
): Promise<FakeKernel> {
  const socketPath = join(home, "run", "kernel.sock");
  const owner = readFileSync(join(home, "run", "owner.token"), "utf8").trim();
  const seen = new Map<string, number>();
  const sockets = new Set<Socket>();
  const blob = bigAnswer();
  const blobDigest = createHash("sha256").update(blob).digest("hex");
  let slowUsed = false;
  // The id of the first ping of the two-answers script, held until the second ping is on the wire.
  let held: string | undefined;
  // The command ID of the ideas.add that drop_once_write lost; its retry must carry the same one.
  let lost: unknown;

  const answerPlain = (socket: Socket, request: Request): void => {
    if (request.method === "kernel.ping") {
      socket.write(reply(request.id, { pong: true }));
    } else if (request.method === "store.put_blob") {
      socket.write(reply(request.id, { sha256: "0".repeat(64), bytes: 0 }));
    } else {
      socket.write(failure(request.id, -32601, "ERR_UNKNOWN_METHOD"));
    }
  };

  const answer = (socket: Socket, request: Request, count: number): void => {
    const ping = request.method === "kernel.ping";
    switch (script) {
      case "silent":
        return;
      case "notify":
        socket.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "kernel.keepalive", params: {} })}\n`,
        );
        socket.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "run.event",
            params: { run_id: "run-n", run_seq: 1, event_type: "status" },
          })}\n`,
        );
        break;
      case "half_line":
        socket.end('{"jsonrpc":"2.0","id":"');
        return;
      case "garbage":
        socket.write("this is not json\n");
        return;
      case "drop_write":
        if (request.method === "run.submit" || request.method === "ideas.add") socket.destroy();
        return;
      case "drop_once_write":
        // The first ideas.add is lost on the wire. Its retry is answered only when it carries the same command ID.
        if (request.method !== "ideas.add") break;
        if (count === 0) {
          lost = commandIdOf(request);
          socket.destroy();
          return;
        }
        if (commandIdOf(request) !== lost) {
          socket.write(failure(request.id, -32602, "ERR_TEST_OTHER_COMMAND"));
          return;
        }
        socket.write(reply(request.id, sample({ t: "contract", name: "IdeaCard" })));
        return;
      case "drop_shutdown":
        if (request.method === "kernel.shutdown") socket.destroy();
        return;
      case "too_large":
        if (ping) {
          const padding = "x".repeat(FOUR_MIB);
          socket.write(`{"jsonrpc":"2.0","id":"${request.id}","result":{"pong":"${padding}"}}\n`);
          return;
        }
        break;
      case "bad_answer":
        if (ping) {
          socket.write(reply(request.id, { pong: "yes" }));
          return;
        }
        break;
      case "two_answers":
        // The first ping is answered twice, once the second ping is on the wire, so that both calls are open
        // when the duplicate arrives. The second ping is never answered.
        if (ping) {
          if (count === 0) {
            held = request.id;
          } else if (held !== undefined) {
            const line = reply(held, { pong: true });
            socket.write(line + line);
            held = undefined;
          }
          return;
        }
        break;
      case "unknown_id":
        if (ping && count === 0) {
          socket.write(reply("never-sent", { pong: true }));
          socket.write(reply(request.id, { pong: true }));
          return;
        }
        break;
      case "slow_first":
        if (ping && !slowUsed) {
          slowUsed = true;
          setTimeout(() => {
            if (socket.writable) socket.write(reply(request.id, { pong: true }));
          }, 800);
          return;
        }
        break;
      case "reply_too_large":
        if (request.method === "run.events") {
          socket.write(
            failure(request.id, -32004, "ERR_REPLY_TOO_LARGE", {
              sha256: blobDigest,
              size: blob.length,
            }),
          );
          return;
        }
        if (request.method === "store.get_blob") {
          const { project_id, sha256, offset, length } = request.params as {
            project_id: string;
            sha256: string;
            offset: number;
            length: number;
          };
          if (sha256 !== blobDigest) {
            socket.write(failure(request.id, -32003, "ERR_NOT_FOUND"));
            return;
          }
          const chunk = blob.subarray(offset, offset + length);
          socket.write(
            reply(request.id, {
              sha256,
              project_id,
              total: blob.length,
              length: chunk.length,
              offset,
              data_hex: chunk.toString("hex"),
            }),
          );
          return;
        }
        break;
      case "stale_lease":
        // The kernel refuses a subscriber whose lease has moved on: a failure without an ID, then the close.
        socket.end(failure(null, -32002, "ERR_STALE_LEASE"));
        return;
      case "needs_review":
        // A store write whose crash cannot be explained: the kernel answers with the review code and keeps the connection.
        if (request.method === "store.put_blob") {
          socket.write(failure(request.id, -32005, "ERR_NEEDS_REVIEW"));
          return;
        }
        break;
      case "plain":
        break;
    }
    answerPlain(socket, request);
  };

  let connections = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    connections += 1;
    const connection = connections;
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let pending = "";
    let handshaken = false;
    socket.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      let at = pending.indexOf("\n");
      while (at >= 0) {
        const line = pending.slice(0, at);
        pending = pending.slice(at + 1);
        at = pending.indexOf("\n");
        const request = JSON.parse(line) as Request;
        const write = (text: string): void => {
          if (socket.writable) socket.write(text);
        };
        const hook = (count: number): Hook => ({
          request,
          connection,
          count,
          write,
          notify: (method, params) => {
            if (socket.writable)
              socket.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
          },
          close: () => socket.end(),
        });
        if (!handshaken) {
          handshaken = true;
          if (custom?.(hook(0)) === true) continue;
          const token = request.params.session_token;
          if (typeof token === "string" && token !== owner && !RUN_TOKEN.test(token)) {
            socket.write(failure(request.id, -32001, "ERR_UNAUTHENTICATED"));
            socket.destroy();
            return;
          }
          socket.write(
            reply(request.id, {
              protocol: { major: 1, minor: 0 },
              server_version: "0.1.0",
              capabilities: ["kernel", "run", "store"],
              instance_id: "fake-kernel-1",
            }),
          );
          continue;
        }
        const count = seen.get(request.method) ?? 0;
        seen.set(request.method, count + 1);
        if (custom?.(hook(count)) === true) continue;
        answer(socket, request, count);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  return {
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

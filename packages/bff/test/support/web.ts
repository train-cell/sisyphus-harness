/** A server with nothing behind it unless a test says so, and a browser that sends exactly what a test wants. */
import { request } from "node:http";
import { connect } from "node:net";
import type { Page } from "../../src/page.ts";
import type { Ports } from "../../src/ports.ts";
import { startWeb, type WebOptions, type WebServer } from "../../src/server.ts";
import type { Grant } from "../../src/sessions.ts";
import type { Envelope, NewSession, StreamMessage } from "../../src/wire.ts";

const file = (text: string, type: string, isFixed: boolean) => ({
  bytes: Buffer.from(text),
  type,
  etag: `"${text.length}"`,
  isFixed,
});
export const PAGE: Page = new Map([
  ["/index.html", file("<!doctype html><title>page</title>", "text/html; charset=utf-8", false)],
  ["/assets/page-1.js", file("export {};", "text/javascript; charset=utf-8", true)],
]);

export const builtProgram = (text: string) => ({
  bytes: Buffer.from(text),
  type: "text/javascript; charset=utf-8",
  etag: `"${text.length}"`,
  isFixed: false,
});
/** stands in: the two built programs of the frame, which the server only copies. The real ones run in the browser tests. */
export const BUILT: Page = new Map([
  ...PAGE,
  ["/frame/frame.js", builtProgram("frame();")],
  ["/frame/mermaid.js", builtProgram("diagrams();")],
]);

/** stands in: the command line, for what a server says before it asks anybody. The lab gives the real kernel, runs and files. */
export const NO_PORTS: Ports = {
  openKernel: () => Promise.reject(new Error("no kernel in this test")),
  begin: null,
  project: null,
  root: null,
  branch: () => Promise.resolve(null),
  changes: () => Promise.resolve([]),
  needsTerminal: () => false,
  command: "harness",
};
export const ALL: Grant = { projects: null };

const open: WebServer[] = [];
export async function serve(given: Partial<WebOptions> = {}): Promise<WebServer> {
  const server = await startWeb({ ports: NO_PORTS, page: PAGE, port: 0, ...given });
  open.push(server);
  return server;
}
export async function closeServers(): Promise<void> {
  for (const server of open.splice(0)) await server.close();
}

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
}
/** The data of a success, or the code of a failure. */
export const dataOf = <T>(answer: Answer): T => {
  const envelope = JSON.parse(answer.text) as Envelope<T>;
  if (!envelope.ok) throw new Error(`${answer.status} ${envelope.error.code}`);
  return envelope.data;
};
export const codeOf = (answer: Answer): string => {
  const envelope = JSON.parse(answer.text) as Envelope<unknown>;
  return envelope.ok ? "ok" : envelope.error.code;
};

export type Headers = Readonly<Record<string, string | undefined>>;

export const portOf = (server: WebServer): number => Number(new URL(server.origin).port);

/** One request. A header with the value undefined is left out. */
export function send(
  server: WebServer,
  method: string,
  path: string,
  headers: Headers = {},
  body?: string | Buffer,
): Promise<Answer> {
  const port = portOf(server);
  const given: Record<string, string> = {};
  if (body !== undefined) given["content-length"] = String(Buffer.byteLength(body));
  for (const [name, value] of Object.entries({ host: `127.0.0.1:${port}`, ...headers }))
    if (value !== undefined) given[name] = value;
  return new Promise((done, fail) => {
    const sent = request({ host: "127.0.0.1", port, method, path, headers: given, agent: false });
    // A server that answers before it has read a whole body (a 413) may close the connection while the body is still
    // being written. The answer it sent is the answer; a write that failed after it is not a failure of the request.
    let answered = false;
    sent.once("error", (error) => {
      if (!answered) fail(error);
    });
    sent.once("response", (response) => {
      answered = true;
      const pieces: Buffer[] = [];
      response.on("data", (piece: Buffer) => pieces.push(piece));
      response.once("error", fail);
      response.once("end", () =>
        done({
          status: response.statusCode ?? 0,
          headers: response.headers,
          text: Buffer.concat(pieces).toString("utf8"),
        }),
      );
    });
    sent.end(body);
  });
}

/** Bytes as they are, for requests that no library would send. */
export function raw(server: WebServer, lines: readonly string[]): Promise<Answer> {
  return new Promise((done, fail) => {
    const socket = connect(portOf(server), "127.0.0.1");
    let text = "";
    socket.once("error", fail);
    socket.on("data", (piece) => {
      text += piece.toString("utf8");
    });
    socket.once("close", () => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const [first = "", ...names] = head.split("\r\n");
      const headers = Object.fromEntries(
        names.map((line) => {
          const at = line.indexOf(":");
          return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()];
        }),
      );
      done({ status: Number(first.split(" ")[1]), headers, text: rest.join("\r\n\r\n") });
    });
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  });
}

/** A browser that has signed in. */
export class Browser {
  readonly server: WebServer;
  readonly cookie: string;
  readonly csrf: string;

  private constructor(server: WebServer, cookie: string, csrf: string) {
    this.server = server;
    this.cookie = cookie;
    this.csrf = csrf;
  }

  static async signIn(server: WebServer, grant: Grant = ALL): Promise<Browser> {
    const answer = await signIn(server, server.code(grant));
    const [set = ""] = [answer.headers["set-cookie"] ?? ""].flat();
    return new Browser(server, set.split(";")[0] ?? "", dataOf<NewSession>(answer).csrf_token);
  }

  /** What the page shows with every request. */
  get #shown() {
    return { cookie: this.cookie, "x-csrf-token": this.csrf };
  }

  get(path: string, headers: Headers = {}): Promise<Answer> {
    return send(this.server, "GET", `/api/v1${path}`, { ...this.#shown, ...headers });
  }

  change(method: string, path: string, body?: unknown, headers: Headers = {}): Promise<Answer> {
    const all = {
      ...this.#shown,
      origin: this.server.origin,
      "content-type": "application/json",
      ...headers,
    };
    const text = body === undefined ? undefined : JSON.stringify(body);
    return send(this.server, method, `/api/v1${path}`, all, text);
  }

  post(path: string, body: unknown = {}): Promise<Answer> {
    return this.change("POST", path, body);
  }

  async read<T>(path: string): Promise<T> {
    return dataOf<T>(await this.get(path));
  }

  /** Follows a run like the page does. Leaving the loop closes the connection. */
  follow(runId: string, after = 0): AsyncGenerator<StreamMessage, void, undefined> {
    return this.#stream(`/runs/${runId}/events`, after);
  }

  /** Follows the one run of a session, the same way. */
  followSession(sessionId: string, after = 0): AsyncGenerator<StreamMessage, void, undefined> {
    return this.#stream(`/sessions/${sessionId}/events`, after);
  }

  async *#stream(path: string, after: number): AsyncGenerator<StreamMessage, void, undefined> {
    const leave = new AbortController();
    const response = await fetch(`${this.server.origin}/api/v1${path}`, {
      headers: { ...this.#shown, "last-event-id": String(after) },
      signal: leave.signal,
    });
    if (!response.ok || response.body === null) throw new Error(await response.text());
    let text = "";
    const letters = new TextDecoder();
    try {
      for await (const piece of response.body) {
        text += letters.decode(piece, { stream: true });
        for (let at = text.indexOf("\n\n"); at >= 0; at = text.indexOf("\n\n")) {
          const message = messageIn(text.slice(0, at));
          text = text.slice(at + 2);
          if (message !== null) yield message;
        }
      }
    } finally {
      leave.abort();
    }
  }
}

/** Null for a sign of life. */
function messageIn(text: string): StreamMessage | null {
  const lines = text.split("\n");
  const of = (name: string) =>
    lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
  const type = of("event");
  if (type === undefined) return null;
  return { type, ...(JSON.parse(of("data") ?? "{}") as object) } as StreamMessage;
}

export const signIn = (server: WebServer, code: string, headers: Headers = {}): Promise<Answer> =>
  send(
    server,
    "POST",
    "/api/v1/auth/session",
    { origin: server.origin, "content-type": "application/json", ...headers },
    JSON.stringify({ code }),
  );

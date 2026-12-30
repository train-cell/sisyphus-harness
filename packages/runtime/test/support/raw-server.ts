/**
 * An HTTP server on a free port that answers with exactly the bytes a test gives, and keeps what it was sent. For what no
 * cassette can say: broken streams, hostile servers and the headers of a request.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface RawAnswer {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body: string;
}

export interface RawServer {
  readonly url: string;
  readonly seen: Seen[];
}

const open: Server[] = [];

/** Answers the requests in order. The last answer repeats. One that is a function looks at the request first. */
export async function rawServer(
  ...answers: (RawAnswer | ((request: Seen) => RawAnswer | Promise<RawAnswer>))[]
): Promise<RawServer> {
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const piece of request) body += String(piece);
    const given = answers[Math.min(seen.length, answers.length - 1)];
    const { method = "", url = "", headers } = request;
    const asked: Seen = { method, url, headers, body };
    seen.push(asked);
    const answer = typeof given === "function" ? await given(asked) : given;
    response.writeHead(answer?.status ?? 200, {
      "content-type": "text/event-stream",
      ...answer?.headers,
    });
    response.end(answer?.body ?? "");
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  open.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

export async function closeRawServers(): Promise<void> {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

/** OpenAI chunks from deltas. A `finish` of null leaves the end signal out. */
export function openaiSse(
  deltas: readonly unknown[],
  finish: string | null,
  usage?: unknown,
): string {
  const chunk = (choices: unknown[], rest = {}) =>
    `data: ${JSON.stringify({ id: "r", object: "chat.completion.chunk", created: 1, model: "replay-model", choices, ...rest })}\n\n`;
  return [
    ...deltas.map((delta) => chunk([{ index: 0, delta, finish_reason: null }])),
    ...(finish === null ? [] : [chunk([{ index: 0, delta: {}, finish_reason: finish }])]),
    ...(usage === undefined ? [] : [chunk([], { usage })]),
    "data: [DONE]\n\n",
  ].join("");
}

/** One piece of a tool call, as OpenAI sends it. */
export const piece = (index: number, id: string | undefined, name?: string, text = "") => ({
  tool_calls: [
    {
      index,
      ...(id === undefined ? {} : { id, type: "function" }),
      function: { ...(name === undefined ? {} : { name }), arguments: text },
    },
  ],
});

/** Anthropic events, each with its own type as the event name. */
export function anthropicSse(events: readonly { type: string }[]): string {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

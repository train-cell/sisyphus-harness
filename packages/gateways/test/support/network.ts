/** The network between this computer and a channel, which is down for as many questions as a test wants. */
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** stands in: the network between this computer and a channel, which a test may not reach. Its next lookups answer 503 on purpose. */
export interface Network {
  readonly url: string;
  down(count: number): void;
  accepted(): number;
  /** How many questions got no answer. */
  refused(): number;
  close(): Promise<void>;
}

export async function networkTo(target: string): Promise<Network> {
  const upstream = new URL(target);
  let refusing = 0;
  let accepted = 0;
  let refused = 0;
  const server: Server = createServer((request, response) => {
    // The lookups are refused, and nothing else: a poll of the channel is retried by the poll itself, and counting it here would make
    // the number of tries of the reconnect depend on the poll.
    if (refusing > 0 && request.url?.startsWith("/lookup")) {
      refusing -= 1;
      refused += 1;
      response.statusCode = 503;
      response.end();
      return;
    }
    accepted += 1;
    const forward = httpRequest(
      {
        host: upstream.hostname,
        port: upstream.port,
        path: request.url,
        method: request.method,
        headers: request.headers,
      },
      (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      },
    );
    forward.on("error", () => {
      response.statusCode = 502;
      response.end();
    });
    request.pipe(forward);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port: own } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${own}`,
    down: (count) => {
      refusing = count;
    },
    accepted: () => accepted,
    refused: () => refused,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

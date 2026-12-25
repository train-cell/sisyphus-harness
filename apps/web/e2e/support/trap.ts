/**
 * An address on this computer that nobody has a reason to speak to. It counts every connection, also one that never asks for anything, so
 * a page that only wanted to say "I was opened" is heard too. The browser of the tests can reach it: nothing but the page's own walls keeps
 * content away from it.
 */
import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export class Trap {
  readonly #server: Server;
  readonly #calls: Socket;
  readonly url: string;
  /** What was asked for, and `connection` for each one that was opened. */
  heard: string[] = [];

  private constructor(server: Server, calls: Socket) {
    this.#server = server;
    this.#calls = calls;
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on("connection", () => this.heard.push("connection"));
    calls.on("message", () => this.heard.push("datagram"));
    server.on("request", (request) => this.heard.push(`${request.method} ${request.url}`));
  }

  /** `pages`: what it serves, for the proof that the same content really speaks to it when nothing holds it. */
  static async open(pages: (path: string) => string | null = () => null): Promise<Trap> {
    const server = createServer((request, response) => {
      const page = pages(request.url ?? "/");
      response.writeHead(page === null ? 204 : 200, { "content-type": "text/html; charset=utf-8" });
      response.end(page ?? undefined);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // The way that calls between browsers take. No rule for pages of the usual kind knows it.
    const calls = createSocket("udp4");
    calls.bind(0, "127.0.0.1");
    await once(calls, "listening");
    return new Trap(server, calls);
  }

  get callPort(): number {
    return this.#calls.address().port;
  }

  async close(): Promise<void> {
    this.#calls.close();
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }
}

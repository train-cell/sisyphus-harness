/** Raw HTTP over a real socket, for requests that no client library would send: headers sent twice, bodies that stop, bytes that lie. */
import { createConnection } from "node:net";

export interface RawReply {
  /** 0 when the connection ended without an answer. */
  readonly status: number;
  /** The headers as text, in small letters. */
  readonly head: string;
  readonly body: string;
}

/** Sends the bytes as they are and reads until the other side ends the connection. A server that never ends it fails the test. */
export function raw(port: number, bytes: Buffer | string, host = "127.0.0.1"): Promise<RawReply> {
  return new Promise((done, fail) => {
    const socket = createConnection({ host, port });
    const pieces: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error(`no end of the connection after 10 s: ${Buffer.concat(pieces).toString()}`));
    }, 10_000);
    socket.on("data", (piece) => pieces.push(Buffer.from(piece)));
    // intentionally ignored: "close" comes after it, and a connection that broke has the status 0
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      const text = Buffer.concat(pieces).toString("utf8");
      const end = text.indexOf("\r\n\r\n");
      done({
        status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0),
        head: (end < 0 ? text : text.slice(0, end)).toLowerCase(),
        body: end < 0 ? "" : text.slice(end + 4),
      });
    });
    socket.on("connect", () => socket.write(bytes));
  });
}

/** The bytes of a request. A header that is given twice in the list is sent twice. */
export function requestBytes(
  line: string,
  headers: readonly (readonly [string, string])[],
  body: Buffer = Buffer.alloc(0),
): Buffer {
  const head = [`${line} HTTP/1.1`, ...headers.map(([name, value]) => `${name}: ${value}`), "", ""];
  return Buffer.concat([Buffer.from(head.join("\r\n"), "latin1"), body]);
}

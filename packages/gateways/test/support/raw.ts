/** Raw HTTP over a real socket, for requests that a client library would not send (repeated headers, stalled bodies). */
import { createConnection } from "node:net";

export interface RawReply {
  /** The status of the answer, or 0 when no answer came before the socket closed or the wait ended. */
  readonly status: number;
  readonly body: string;
}

/** Sends the bytes as they are. The answer is read as far as it came, also when the wait ends first. */
export function raw(port: number, bytes: Buffer | string, waitMs = 2_000): Promise<RawReply> {
  return new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let received = "";
    const finish = (): RawReply => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(received)?.[1] ?? 0);
      const body = received.includes("\r\n\r\n") ? (received.split("\r\n\r\n")[1] ?? "") : "";
      return { status, body };
    };
    const timer = setTimeout(() => {
      socket.destroy();
      done(finish());
    }, waitMs);
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      done(finish());
    });
    socket.on("connect", () => socket.write(bytes));
  });
}

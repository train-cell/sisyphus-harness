/** A stream for somebody who reads slowly, over a real connection (plan H9). */
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { Stream } from "../../src/openai/writers.ts";

it("a stream waits for a slow reader, keeps nothing at the connection for it, and ends with a reader that goes", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = connect((server.address() as AddressInfo).port, "127.0.0.1");
  onTestFinished(() => {
    client.destroy();
    server.close();
  });
  client.write("POST / HTTP/1.1\r\nhost: x\r\n\r\n");
  const [, response] = (await once(server, "request")) as [unknown, ServerResponse];
  const stream = new Stream({ response, created: 0, headers: {} }, false);
  stream.begins({ id: "chatcmpl-1", model: "m" });
  const before = response.listenerCount("close");
  const piece = "λέξη ".repeat(900_000);
  let isWritten = false;
  let bytes = 0;
  for (let at = 0; at < 15; at += 1) {
    client.pause();
    isWritten = false;
    const written = stream.text(piece, false).then(() => {
      isWritten = true;
    });
    // Everything that was on its way has arrived by now, and still nobody has read it.
    await new Promise((done) => setImmediate(done));
    expect(isWritten).toBe(false);
    client.on("data", (part) => {
      bytes += part.length;
    });
    client.resume();
    await written;
    client.removeAllListeners("data");
    expect(response.listenerCount("close")).toBe(before);
  }
  expect(bytes).toBeGreaterThan(piece.length);
  client.pause();
  const last = stream.text(piece, false);
  client.destroy();
  await last;
});

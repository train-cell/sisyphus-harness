/**
 * The sound of a voice note, read from the transport's media route (plan §13, function 2). The transport is outside us, so a local server
 * stands in for it, with the same HTTP shape. Both tests run the real reader; only the far side is played.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MOST_VOICE_BYTES } from "@harness/gateways";
import { describe, expect, it } from "vitest";
import { soundOf } from "../src/gateway/voice.ts";

interface Transport {
  readonly url: string;
  close(): Promise<void>;
}

/** A local HTTP server on 127.0.0.1 that answers with the handler. Closing it drops every connection still open. */
async function transportWith(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Transport> {
  // stands in: the media route of the WhatsApp transport (the side outside us); a local server answers the way that side would.
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("the sound of a voice note, from the transport", () => {
  it("a sound of a normal size comes back as the bytes that the transport sent", async () => {
    const sent = Buffer.from("OggS sound of a short note");
    const transport = await transportWith((_request, response) => {
      response.writeHead(200, { "content-type": "audio/ogg" });
      response.end(sent);
    });
    try {
      const bytes = await soundOf(transport.url, "ref-short");
      expect(Buffer.from(bytes).equals(sent)).toBe(true);
    } finally {
      await transport.close();
    }
  });

  it("a sound longer than the speech program takes is refused, and the transport is told to stop sending", async () => {
    // The sender would go on for ever. It stops at a cap above the limit, so that a reader without a limit ends with a bounded memory.
    const CAP = MOST_VOICE_BYTES + 16 * 1024 * 1024;
    const chunk = Buffer.alloc(1024 * 1024, 7);
    let sent = 0;
    let stoppedEarly = false;
    const transport = await transportWith((_request, response) => {
      response.writeHead(200, { "content-type": "audio/ogg" });
      response.on("close", () => {
        if (!response.writableFinished) stoppedEarly = true;
      });
      const pump = (): void => {
        while (!response.destroyed) {
          if (sent >= CAP) {
            response.end();
            return;
          }
          sent += chunk.length;
          if (!response.write(chunk)) {
            response.once("drain", pump);
            return;
          }
        }
      };
      pump();
    });
    try {
      // The outcome is reduced to a short text, so that a failing test does not print the whole sound it got.
      const outcome = await soundOf(transport.url, "ref-long").then(
        (bytes) => `resolved with ${bytes.length} bytes`,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(outcome).toMatch(/longer than/);
      await expect.poll(() => stoppedEarly, { timeout: 10_000 }).toBe(true);
      expect(sent).toBeLessThan(CAP);
    } finally {
      await transport.close();
    }
  });

  it("a transport that never answers makes the request end in time, and does not wait for ever", async () => {
    // The request is kept open and never answered. The wait is a parameter of the test, not the length of a real one.
    const transport = await transportWith(() => {
      // never answers
    });
    try {
      await expect(soundOf(transport.url, "ref-silent", { waitMs: 300 })).rejects.toThrow();
    } finally {
      await transport.close();
    }
  });
});

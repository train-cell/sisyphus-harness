/** Bounded reads of request bodies. The size is checked while the bytes arrive, so a body is never held past its limit. */
import type { IncomingMessage } from "node:http";
import { GatewayError } from "./errors.ts";

/** Refuses a body that declares itself larger than the limit, before any of it is read. A missing length is left to `readBounded`. */
export function checkDeclaredLength(request: IncomingMessage, maxBytes: number): void {
  const declared = request.headers["content-length"];
  if (declared === undefined) return;
  if (typeof declared !== "string" || !/^[0-9]{1,12}$/.test(declared))
    throw new GatewayError("ERR_BODY", "content-length is a number");
  if (Number(declared) > maxBytes)
    throw new GatewayError("ERR_TOO_LARGE", "the body is larger than the limit");
}

/** Reads the body up to the limit. Past it the read stops, and the caller answers 413 and closes the connection. */
export function readBounded(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const pieces: Buffer[] = [];
    let size = 0;
    let refused = false;
    request.on("data", (piece: Buffer) => {
      if (refused) return;
      size += piece.length;
      if (size > maxBytes) {
        refused = true;
        fail(new GatewayError("ERR_TOO_LARGE", "the body is larger than the limit"));
        return;
      }
      pieces.push(piece);
    });
    request.on("end", () => {
      if (!refused) done(Buffer.concat(pieces));
    });
    request.on("error", fail);
  });
}

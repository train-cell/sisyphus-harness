/** Bodies of requests: the size is checked while the bytes arrive, and the text before anything is made of it. */
import type { IncomingMessage } from "node:http";
import { ContractError, type JsonValue, KernelError, parseStrict } from "@harness/protocol";
import { GatewayError } from "./errors.ts";
import { headerOf } from "./listen.ts";

/** Refuses a body that declares itself larger than the limit, before any of it is read. A missing length is left to `readBounded`. */
export function checkDeclaredLength(request: IncomingMessage, maxBytes: number): void {
  const declared = headerOf(request, "content-length");
  if (declared === undefined) return;
  if (!/^[0-9]{1,12}$/.test(declared))
    throw new GatewayError("ERR_BODY", "content-length is a number");
  if (Number(declared) > maxBytes) throw tooLarge(maxBytes);
}

const tooLarge = (maxBytes: number): GatewayError =>
  new GatewayError("ERR_TOO_LARGE", `the body is larger than ${maxBytes} bytes`);

/** Reads the body up to the limit. Past it nothing more is kept, and the caller answers 413. */
export function readBounded(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const pieces: Buffer[] = [];
    let size = 0;
    request.on("data", (piece: Buffer) => {
      size += piece.length;
      if (size > maxBytes) {
        pieces.length = 0;
        fail(tooLarge(maxBytes));
        return;
      }
      pieces.push(piece);
    });
    request.on("end", () => done(Buffer.concat(pieces)));
    request.on("error", fail);
  });
}

/** Deeper than any sender needs, and far from the depth at which the kernel refuses what we wrap it into. */
const MOST_DEPTH = 32;

function isDeeperThan(value: JsonValue, levels: number): boolean {
  if (value === null || typeof value !== "object") return false;
  return levels === 0 || Object.values(value).some((one) => isDeeperThan(one, levels - 1));
}

/** The JSON object in a body. The bytes have to be UTF-8: a wrong one is refused and never read as something else. */
export function objectIn(body: Buffer, maxBytes: number): { readonly [key: string]: JsonValue } {
  const wrong = (why: string): GatewayError => new GatewayError("ERR_BODY", why);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    throw wrong("the body is not UTF-8");
  }
  let value: JsonValue;
  try {
    value = parseStrict(text, maxBytes);
  } catch (error) {
    if (error instanceof ContractError)
      throw wrong(`the body is not strict JSON: ${error.message}`);
    throw error;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw wrong("the body has to be a JSON object");
  if (isDeeperThan(value, MOST_DEPTH)) throw wrong(`the body is deeper than ${MOST_DEPTH} levels`);
  return value;
}

/** Whether the kernel, or its client on this side, did not take the form of what we sent. Then the sender is wrong and not the kernel. */
export const isAboutTheForm = (error: unknown): boolean =>
  error instanceof KernelError &&
  /^ERR_(?:SCHEMA_|JSON_|CONTRACT_RULE$|INVALID_INPUT$)/.test(error.code);

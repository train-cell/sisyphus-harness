/** Bodies of requests: strict JSON, of a known size, with exactly the fields that the route has. */
import { ContractError, type JsonValue, parseStrict } from "@harness/protocol";
import { ApiError, badRequest } from "./errors.ts";
import { BODY_MS } from "./limits.ts";

export const MOST_BYTES = 1 << 20;

/** How much of a body that is too large is read to its end before the refusal goes out. A route that takes more than this has a little on top. */
const DRAIN_CAP = 4 << 20;
const DRAIN_MORE = 1 << 20;

/** How large a body may be, and how long it may take to arrive. A session has its own numbers (`limits.ts`). */
export interface BodyLimits {
  readonly most: number;
  readonly ms: number;
}

export type Fields = { readonly [name: string]: JsonValue | undefined };

/** A form of another page cannot send this type without a question of the browser, and that question is refused. */
const JSON_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export async function bodyOf(
  request: Request,
  fields: readonly string[],
  limits: BodyLimits = { most: MOST_BYTES, ms: BODY_MS },
): Promise<Fields> {
  // The body is read to its end before anything is refused, so that a client still sending gets its answer, not a reset.
  const bytes = await read(request, limits);
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? ""))
    throw new ApiError(415, "ERR_CONTENT_TYPE", "the body has to be application/json");
  const text = decode(bytes);
  let value: JsonValue;
  try {
    value = parseStrict(text, limits.most);
  } catch (error) {
    throw error instanceof ContractError ? error : badRequest("the body is no JSON");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw badRequest("the body has to be a JSON object");
  const unknown = Object.keys(value).find((name) => !fields.includes(name));
  if (unknown !== undefined) throw badRequest(`the body has a field that is not known here`);
  return value as Fields;
}

async function read(request: Request, { most, ms }: BodyLimits): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  let larger = false;
  const reader = request.body?.getReader();
  const late = AbortSignal.timeout(ms);
  const cap = Math.max(DRAIN_CAP, most + DRAIN_MORE);
  for (;;) {
    const next = reader === undefined ? { done: true as const } : await nextPiece(reader, late);
    if (next.done) break;
    size += next.value.length;
    // A body that is too large is read to its end, up to the cap, and only then refused: a client that is still sending
    // gets its answer, not a reset. Past that cap the refusal goes out at once.
    if (size > cap)
      throw new ApiError(413, "ERR_TOO_LARGE", `the body is larger than ${most} bytes`);
    if (size > most) larger = true;
    else pieces.push(next.value);
  }
  if (larger) throw new ApiError(413, "ERR_TOO_LARGE", `the body is larger than ${most} bytes`);
  return Buffer.concat(pieces);
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw badRequest("the body is no UTF-8");
  }
}

/** One step of reading a body: the next piece, or the end of it. */
type Piece = { readonly done: true } | { readonly done: false; readonly value: Uint8Array };

/** The next piece of the body, or a refusal when the body comes too slowly: nothing waits for ever on a body. */
function nextPiece(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  late: AbortSignal,
): Promise<Piece> {
  return new Promise((done, fail) => {
    const stop = () => {
      // intentionally ignored: the body is refused already, and a reader that cannot be cancelled is closed by its stream
      reader.cancel().catch(() => undefined);
      fail(new ApiError(429, "ERR_TOO_SLOW", "the body came too slowly. Send it again", "safe"));
    };
    if (late.aborted) return stop();
    late.addEventListener("abort", stop, { once: true });
    reader
      .read()
      .then(done, fail)
      .finally(() => late.removeEventListener("abort", stop));
  });
}

export function textIn(fields: Fields, name: string, most: number): string {
  const value = fields[name];
  if (typeof value !== "string" || value.trim() === "" || [...value].length > most)
    throw badRequest(`${name} has to be a text with 1 to ${most} letters`);
  return value;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Bytes that a page sends as base64. What is larger is refused before anything is unpacked. */
export function bytesIn(fields: Fields, name: string, most: number): Buffer {
  const value = fields[name];
  if (typeof value !== "string" || value.length % 4 !== 0 || !BASE64.test(value))
    throw badRequest(`${name} has to be bytes in base64`);
  const size = (value.length / 4) * 3 - (/=*$/.exec(value)?.[0].length ?? 0);
  if (size > most) throw new ApiError(413, "ERR_TOO_LARGE", `${name} is larger than ${most} bytes`);
  return Buffer.from(value, "base64");
}

export function numberIn(fields: Fields, name: string): number {
  const value = fields[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw badRequest(`${name} has to be a whole number of zero or more`);
  return value;
}

/** A switch of the page: true or false. */
export function boolIn(fields: Fields, name: string): boolean {
  const value = fields[name];
  if (typeof value !== "boolean") throw badRequest(`${name} has to be true or false`);
  return value;
}

/** A switch that the page may leave out. */
export function boolOptionalIn(fields: Fields, name: string): boolean | undefined {
  return fields[name] === undefined ? undefined : boolIn(fields, name);
}

const COMMAND = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
export function commandIn(fields: Fields): string {
  const value = fields.command_id;
  if (typeof value !== "string" || !COMMAND.test(value))
    throw badRequest("command_id has to be 8 to 64 letters, digits, _ or -");
  return value;
}

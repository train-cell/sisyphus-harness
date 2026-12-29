/** The way to a server over HTTP: only to its own address, and never faster than a server needs. */
import { setTimeout as pause } from "node:timers/promises";
import { BRAND } from "@harness/protocol";
import { ToolError } from "@harness/tools";
import { lineMeter, PerSecond } from "./rate.ts";
import type { HttpSettings } from "./settings.ts";

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** A server can end its stream each time at once and want to be asked again without a pause. */
const STREAMS_A_SECOND = 5;
const WAIT_MS = 1_000;

/**
 * The kernel was asked about one address, so an answer that leads to another one is an error, and so is one that wants to know who asks.
 * `onFlood` hears why when a stream writes without end.
 */
export function boundTo(
  server: Pick<HttpSettings, "name" | "key">,
  send: Fetch,
  onFlood: (why: string) => void,
): Fetch {
  const streams = new PerSecond(STREAMS_A_SECOND);
  return async (input, init) => {
    if (init?.method === "GET" && !streams.add(1)) {
      await pause(WAIT_MS, undefined, {
        ref: false,
        ...(init.signal == null ? {} : { signal: init.signal }),
      });
    }
    const response = await send(input, { ...init, redirect: "manual" });
    const wanted = wantsPerson(server, response);
    if (wanted === null && (response.status < 300 || response.status > 399))
      return metered(response, onFlood);
    await response.body?.cancel();
    if (wanted !== null)
      throw new ToolError(
        server.key === undefined ? "ERR_MCP_SIGN_IN" : "ERR_MCP_KEY",
        wanted,
        "none",
      );
    throw new ToolError(
      "ERR_MCP_REDIRECT",
      "the server leads to another address, which nobody has allowed",
    );
  };
}

/** What only the person can give. The words of the server about it are not shown. */
function wantsPerson(
  { name: server, key }: Pick<HttpSettings, "name" | "key">,
  { status, headers }: Response,
): string | null {
  if (key !== undefined)
    return status === 401
      ? `the server ${server} does not take your key ${key.name}. Store the right one: ${BRAND.command} key set ${key.name}`
      : null;
  const command = `${BRAND.command} mcp signin ${server}`;
  if (status === 401) return `the server ${server} wants you to sign in: ${command}`;
  const challenge = headers.get("www-authenticate") ?? "";
  return status === 403 && /\berror="?insufficient_scope\b/.test(challenge)
    ? `your sign-in at ${server} does not have the right to this. Sign in again: ${command}`
    : null;
}

function metered(response: Response, onFlood: (why: string) => void): Response {
  const isStream = response.headers.get("content-type")?.startsWith("text/event-stream") === true;
  if (response.body === null || !isStream) return response;
  const meter = lineMeter();
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(piece, out) {
        const why = meter(piece);
        if (why === null) return out.enqueue(piece);
        out.error(new Error(why));
        onFlood(why);
      },
    }),
  );
  return new Response(body, response);
}

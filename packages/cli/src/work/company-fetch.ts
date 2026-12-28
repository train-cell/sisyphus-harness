/**
 * How a message to a server of tools, or a step of a sign-in there, leaves this program: through the proxy of a company and with its
 * certificates, when `config/network.json` names them (decision D178). The proxy gets the name of the host, because the person has written that
 * address or has said yes to it. The file is read for each message, as the kernel does, and nobody goes around it.
 *
 * The `fetch` of Node takes neither a proxy nor certificates of ours, so this one is made of `node:https`. It follows no redirect.
 */
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, isIP, type Socket } from "node:net";
import { Readable } from "node:stream";
import { connect as overTls } from "node:tls";
import { askWay, type CompanyProxy, NO_PASSWORD } from "@harness/browser/onward";
import type { Fetch } from "@harness/mcp";
import { ToolError } from "@harness/tools";
import { messageOf } from "../cause.ts";
import { isLoopback } from "../models/settings.ts";
import { type Company, readCompany } from "./company.ts";

const TO_CONNECT_MS = 15_000;
/** Answers with these numbers have no body. */
const BARE = [204, 205, 304];
/** Nothing has left this computer, and the person can read why. */
const notSent = (why: string) => new ToolError("ERR_MCP_NETWORK", why, "none");

export const companyFetch =
  (appHome: string, connectMs = TO_CONNECT_MS): Fetch =>
  async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    // What is on this computer needs no way out, and a file that is wrong stops nothing that stays here.
    if (isLoopback(url)) return fetch(input, init);
    if (url.protocol !== "https:") throw notSent("a server on another computer needs https");
    const company = await readCompany(appHome).catch((error: unknown) => {
      throw notSent(messageOf(error));
    });
    if (company.proxy === undefined && company.ca === undefined) return fetch(input, init);
    return sent(new Request(input, init), company, connectMs);
  };

async function sent(request: Request, { proxy, ca }: Company, connectMs: number) {
  const { method, signal } = request;
  const url = new URL(request.url);
  const body = Buffer.from(await request.arrayBuffer());
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || 443);
  const trust = { ...(ca === undefined ? {} : { ca: [...ca] }) };
  const socket =
    proxy === undefined ? null : await wayThrough(proxy, { host, port }, { connectMs, signal });
  const response = await new Promise<IncomingMessage>((done, fail) => {
    const asking = httpsRequest(url, {
      ...{ method, signal, timeout: connectMs, ...trust },
      headers: {
        ...Object.fromEntries(request.headers),
        // Without an agent Node would write port 80 behind it.
        host: url.host,
        // Nothing here unpacks an answer.
        "accept-encoding": "identity",
        "content-length": body.length,
      },
      ...(socket === null
        ? { agent: false }
        : {
            // No word about an agent here: with one of its own Node opens a connection by itself, past the proxy, and never uses this one.
            createConnection: () =>
              overTls({ socket, host, servername: isIP(host) === 0 ? host : "", ...trust }),
          }),
    });
    asking.once("error", fail).once("response", done);
    // Only until the connection stands: a server may think for a long time about its answer.
    asking.once("timeout", () => asking.destroy(new Error("the server does not answer")));
    asking.once("socket", (used) => used.once("secureConnect", () => used.setTimeout(0)));
    asking.end(body);
  }).catch((error: unknown) => {
    socket?.destroy();
    // As the fetch of Node says it: whoever has stopped it hears their own reason.
    signal.throwIfAborted();
    throw new TypeError(`the server cannot be reached: ${messageOf(error)}`, { cause: error });
  });
  return answerOf(response);
}

/** A connection to the proxy that leads to this place. */
async function wayThrough(
  proxy: CompanyProxy,
  place: { readonly host: string; readonly port: number },
  { connectMs, signal }: { readonly connectMs: number; readonly signal: AbortSignal },
): Promise<Socket> {
  if (proxy.wantsPassword === true) throw notSent(NO_PASSWORD);
  signal.throwIfAborted();
  const socket = connect({ host: proxy.host, port: proxy.port });
  const stop = () => socket.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const isThere = await new Promise<boolean>((done) => {
      socket.setTimeout(connectMs, stop);
      socket.on("error", () => undefined); // intentionally ignored: `close` follows, and it says that there is no connection
      socket.once("close", () => done(false)).once("connect", () => done(true));
    });
    signal.throwIfAborted();
    if (!isThere) throw notSent("the proxy of config/network.json does not answer");
    const why = await askWay(socket, place, connectMs);
    signal.throwIfAborted();
    if (why !== null) throw notSent(why);
    socket.setTimeout(0);
    return socket;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function answerOf(response: IncomingMessage): Response {
  const status = response.statusCode ?? 0;
  const packed = response.headers["content-encoding"] ?? "identity";
  if (status < 200 || status > 599 || packed !== "identity") {
    response.destroy();
    throw new Error("the server gives an answer that nobody here can read");
  }
  const headers = new Headers();
  const { rawHeaders } = response;
  for (let at = 0; at + 1 < rawHeaders.length; at += 2)
    headers.append(rawHeaders[at] ?? "", rawHeaders[at + 1] ?? "");
  if (BARE.includes(status)) {
    response.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status, headers });
}

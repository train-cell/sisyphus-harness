/**
 * The first look at every request, before anything reads it (plan Appendix C "Request validation"). The page has one address, and only
 * that address counts, letter by letter. A site that points its own name at this computer sends another host. A page of another origin
 * sends another origin. Neither gets further than here.
 */
import type { IncomingMessage } from "node:http";
import { ApiError } from "./errors.ts";
import { STREAM_PATH } from "./wire.ts";

export interface Address {
  /** `127.0.0.1:7420` */
  readonly host: string;
  /** `http://127.0.0.1:7420` */
  readonly origin: string;
}

export const addressOf = (port: number): Address => ({
  host: `127.0.0.1:${port}`,
  origin: `http://127.0.0.1:${port}`,
});

/** The address of an HTTPS listener: the page names it with its scheme, and a phone sends that scheme as its origin. */
export const httpsAddressOf = (host: string, port: number): Address => ({
  host: `${host}:${port}`,
  origin: `https://${host}:${port}`,
});

type Incoming = Pick<IncomingMessage, "method" | "url" | "rawHeaders" | "httpVersion">;

const READS = new Set(["GET", "HEAD"]);
const METHODS = new Set([...READS, "POST", "PUT", "DELETE"]);
/** A proxy or a tunnel writes these. Then the real address and scheme are others than the ones that the server sees. */
const FORWARDED = /^(?:forwarded|via|x-real-ip|x-forwarded-.+|cf-.+)$/;

export function check(request: Incoming, address: Address, isUpgrade: boolean): void {
  const headers = headersOf(request.rawHeaders);
  const one = (name: string): string | undefined => {
    const values = headers.get(name) ?? [];
    if (values.length > 1) throw refused(400, "ERR_HEADER", `there is more than one ${name}`);
    return values[0];
  };
  if (request.httpVersion !== "1.1") throw refused(400, "ERR_HEADER", "only HTTP/1.1 is served");
  if (one("host") !== address.host)
    throw refused(421, "ERR_HOST", `this server has the address ${address.origin} and no other`);
  const target = request.url ?? "";
  // `http://other/` and `//other/` name a host in the address, and it would not be the one that was checked.
  if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\"))
    throw refused(400, "ERR_TARGET", "the address has to begin with one stroke");
  for (const name of headers.keys())
    if (FORWARDED.test(name))
      throw refused(403, "ERR_FORWARDED", "requests through a proxy or a tunnel are refused");
  const method = request.method ?? "";
  if (!METHODS.has(method)) throw refused(403, "ERR_METHOD", "this method is not used here");
  const origin = one("origin");
  if (origin === undefined) {
    if (isUpgrade || !READS.has(method))
      throw refused(403, "ERR_ORIGIN", "a change has to say from which page it comes");
  } else if (origin !== address.origin)
    throw refused(403, "ERR_ORIGIN", "this request comes from another page");
  // Browsers say it by themselves, and no page can change it. `none`: the person typed the address.
  const site = one("sec-fetch-site");
  const isTyped = site === "none" && READS.has(method) && !isUpgrade;
  if (site !== undefined && site !== "same-origin" && !isTyped)
    throw refused(403, "ERR_ORIGIN", "this request comes from another page");
  const isStream = target.split("?", 1)[0] === STREAM_PATH;
  if (isUpgrade && target !== STREAM_PATH)
    throw refused(400, "ERR_TARGET", "there is no such stream");
  if (!isUpgrade && isStream) throw refused(426, "ERR_UPGRADE", "this address is for a WebSocket");
}

function headersOf(raw: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const name = (raw[at] ?? "").toLowerCase();
    const values = found.get(name) ?? [];
    values.push(raw[at + 1] ?? "");
    found.set(name, values);
  }
  return found;
}

const refused = (status: 400 | 403 | 421 | 426, code: string, message: string) =>
  new ApiError(status, code, message);

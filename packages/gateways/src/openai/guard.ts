/**
 * The first look at a request, before anything else is read (plan C "Host and Origin checks", "no CORS wildcard"). Only programs on this
 * computer are served. A site that points its own name at this computer sends another Host, a page in a browser sends an Origin, and a tunnel
 * leaves its own headers. None of them gets further than here, and no answer ever has a CORS header.
 */
import type { IncomingMessage } from "node:http";
import { headerOf } from "../core/listen.ts";
import { ApiError } from "./errors.ts";

/** A proxy or a tunnel writes these. */
const FORWARDED = /^(?:forwarded|via|x-real-ip|x-forwarded-.+|cf-.+)$/i;
/** A browser writes these by itself, and no page can take them away. Node.js writes `sec-fetch-mode`, so that one says nothing. */
const FROM_A_PAGE = /^(?:origin|sec-fetch-site)$/i;

export function checkCaller(request: IncomingMessage, port: number): void {
  const host = headerOf(request, "host");
  if (host !== `127.0.0.1:${port}` && host !== `[::1]:${port}`)
    throw new ApiError({
      status: 421,
      code: "wrong_host",
      message: `this server has the address http://127.0.0.1:${port}/v1 and no other`,
    });
  const names = request.rawHeaders.filter((_, at) => at % 2 === 0);
  const refuse = (message: string) => new ApiError({ status: 403, code: "forbidden", message });
  if (names.some((name) => FORWARDED.test(name)))
    throw refuse("requests through a proxy or a tunnel are refused");
  if (names.some((name) => FROM_A_PAGE.test(name)))
    throw refuse("requests of a page in a browser are refused");
}

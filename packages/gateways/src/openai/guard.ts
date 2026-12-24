/**
 * Checks that stop DNS rebinding and browser access (plan C "Host and Origin checks", "no CORS wildcard"). A request is for us only
 * when its Host is exactly our loopback address and port. A request that carries an Origin came from a browser page, so it is refused.
 * No CORS header is ever sent, so a page cannot read an answer either.
 */
import { GatewayError } from "../core/errors.ts";

export function checkHost(host: string | undefined, port: number): void {
  if (host !== `127.0.0.1:${port}` && host !== `[::1]:${port}`)
    throw new GatewayError("ERR_HOST", "the Host of the request is not our loopback address");
}

export function checkNoBrowser(origin: string | undefined): void {
  if (origin !== undefined)
    throw new GatewayError("ERR_ORIGIN", "requests from a browser page are not accepted");
}

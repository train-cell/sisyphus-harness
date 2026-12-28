/**
 * Whether an address names this computer (plan §5.4 "local first", H4). One function for every address that a person, a file or a server names:
 * what stays here needs no encryption, no price and no yes for an unknown host, so a wrong answer costs more than a message.
 *
 * It judges the host as `URL` has read it, which has one form for `127.1`, `0x7f000001` and `2130706433` already. It never looks a name up.
 * `packages/browser/src/policy.ts` has a judge of its own for all kinds of addresses, and `this-computer.test.ts` of the terminal holds both to one table.
 */
import { isIP, isIPv4 } from "node:net";

/**
 * - `number`: the two that the kernel counts as this computer (`is_here` in `crates/harness-kernel/src/provider/grants.rs`).
 * - `usual`: `localhost`, and every other number of 127. They lead here, and the kernel does not say so for a name.
 * - `other`: another spelling, such as `localhost..`, `a.localhost` or `0.0.0.0`. It leads here too, or to somebody who answers for that name, and the
 *   next reader takes it for a server of somebody else. Nobody needs one, so whoever takes addresses refuses it and says what to write.
 */
export type HereAs = "number" | "usual" | "other";

const NUMBERS: ReadonlySet<string> = new Set(["127.0.0.1", "::1"]);
/** IPv4 inside of IPv6: mapped, and as a network without IPv4 reaches the outside. */
const CARRIES_FOUR = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):[0-9a-f]{1,4}$/;

/** `hostname` is the one of a `URL`, with or without brackets. Null: it is not this computer, as far as its spelling says. */
export function thisComputer(hostname: string): HereAs | null {
  const written = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (NUMBERS.has(written)) return "number";
  if (written === "localhost" || isLoop(written)) return "usual";
  // The dots at the end change nothing for whoever looks the name up.
  const host = written.replace(/\.+$/, "");
  if (/^(?:.+\.)?localhost$/.test(host) || isLoop(host)) return "other";
  if (host === "::" || (isIPv4(host) && host.startsWith("0."))) return "other";
  const inside = isIP(host) === 6 ? CARRIES_FOUR.exec(host)?.[1] : undefined;
  return inside !== undefined && [0, 127].includes(Number.parseInt(inside, 16) >> 8)
    ? "other"
    : null;
}

const isLoop = (host: string): boolean => isIPv4(host) && host.startsWith("127.");

/** What a person reads who has written another spelling. */
export const WRITE_IT_SO = "write 127.0.0.1 for this computer";

/** True for an address that never leaves this computer, in a spelling that everybody reads the same way. */
export function isLoopback(hostname: string): boolean {
  const as = thisComputer(hostname);
  return as === "number" || as === "usual";
}

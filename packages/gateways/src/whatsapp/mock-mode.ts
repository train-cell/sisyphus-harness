/**
 * The mock mode of the WhatsApp channel (plan §13, R48): the messages go through a played transport, a server on this computer that stands
 * in for the WhatsApp library. Nothing leaves the computer while the mode is on: the one address that the channel talks to has to be a
 * loopback address, and the check is made before anything is sent.
 */
import { GatewayError } from "../core/errors.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function assertZeroExternalEgress(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new GatewayError("ERR_EGRESS", "the played transport has no readable address");
  }
  if (!LOOPBACK.has(host))
    throw new GatewayError(
      "ERR_EGRESS",
      `the played transport must be on this computer, and ${host} is not: nothing leaves this computer in the mock mode`,
    );
}

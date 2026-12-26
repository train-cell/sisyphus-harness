/**
 * The played transport of the tests: our own mock transport, on the channel that the test starts. The program gives the same one in the mode
 * `mock`; the test gives it to the channel itself, because a channel takes its transport from its caller (`startWhatsapp`). No test replaces it.
 */
import { MockTransport } from "../../src/core/mock-transport.ts";
import { TRAITS } from "../../src/whatsapp/outgoing.ts";

/** The played transport on the channel at `url`, with the settings of the command in the mode `mock`. */
export function playedTransport(url: string): MockTransport {
  return new MockTransport({ url, timeoutMs: 5_000, pollMs: 200, traits: TRAITS });
}

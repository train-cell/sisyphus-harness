/**
 * Reaches the channel again after a sleep (plan §13). The transport connects, and one question is asked: a lookup of a key that nobody
 * sent. When the channel gives no usable answer, the next try waits longer, and a random part keeps many programs from knocking at once.
 * The pauses go through `wait`, so a test moves a simulated clock and nothing sleeps.
 */
import { GatewayError } from "../core/errors.ts";
import type { ChannelTransport } from "../core/types.ts";

/** The codes that mean: the channel is not there yet. Any other error is not a wait, and it is thrown. */
const DOWN: ReadonlySet<string> = new Set(["ERR_CHANNEL_DOWN", "ERR_CONNECT_TIMEOUT"]);

export interface ReconnectOptions {
  readonly transport: ChannelTransport;
  readonly wait: (ms: number) => Promise<void>;
  /** A key that nobody has sent. A channel that is up answers `absent` for it. */
  readonly probeKey: string;
  readonly tries: number;
  /** The first pause. Each pause is twice the one before it, up to `mostMs`. */
  readonly firstMs: number;
  readonly mostMs: number;
  /** A number from 0 up to 1, not reached. The pause is 20 % shorter or longer by it. */
  readonly random: () => number;
}

export interface Reconnected {
  readonly connected: boolean;
  /** How many times the channel was asked, the first time included. */
  readonly tries: number;
  readonly waited_ms: number;
}

export async function reconnect(options: ReconnectOptions): Promise<Reconnected> {
  const { transport, wait, probeKey, tries, firstMs, mostMs, random } = options;
  let waited = 0;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // The connection comes first: the WhatsApp answer to a lookup is "down" until the account is connected. A connect that does not
      // open in time, or a lookup that gets no answer, is a try that failed; the next try waits longer.
      await transport.connect();
      await transport.lookup(probeKey);
      return { connected: true, tries: attempt, waited_ms: waited };
    } catch (error) {
      if (!(error instanceof GatewayError && DOWN.has(error.code))) throw error;
      if (attempt >= tries) return { connected: false, tries: attempt, waited_ms: waited };
      const longest = Math.min(mostMs, firstMs * 2 ** (attempt - 1));
      const pause = Math.round(longest * (0.8 + 0.4 * random()));
      waited += pause;
      await wait(pause);
    }
  }
}

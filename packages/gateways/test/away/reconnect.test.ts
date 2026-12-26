/**
 * The reconnect after a sleep, against a channel that answers like the WhatsApp account: a lookup is "down" until the account is connected,
 * and a connect that does not open in time is a try that failed (plan §13, "reconnect with growing pauses"). The mock transport cannot
 * show either, because its connect does no network check.
 */
import { describe, expect, it } from "vitest";
import { reconnect } from "../../src/away/reconnect.ts";
import { GatewayError } from "../../src/core/errors.ts";
import type { ChannelTransport } from "../../src/core/types.ts";

/**
 * stands in: the account socket of the WhatsApp channel (whatsapp/library-socket.ts). It answers a lookup with ERR_CHANNEL_DOWN until it is
 * connected, and its first connect does not open in time. Each call is written down, so that the order can be seen.
 */
function accountSocket(timeoutsFirst: number) {
  const calls: string[] = [];
  let open = false;
  let timeouts = timeoutsFirst;
  // stands in: the WhatsApp account socket, which refuses a lookup until it is connected, and whose first connect times out.
  const transport = {
    async connect() {
      calls.push("connect");
      if (timeouts > 0) {
        timeouts -= 1;
        throw new GatewayError("ERR_CONNECT_TIMEOUT", "the account did not open in time");
      }
      open = true;
    },
    async lookup() {
      calls.push("lookup");
      if (!open) throw new GatewayError("ERR_CHANNEL_DOWN", "the account is not connected");
      return "absent" as const;
    },
  } as unknown as ChannelTransport;
  return { transport, calls };
}

const options = (transport: ChannelTransport, waits: number[]) => ({
  transport,
  wait: (ms: number) => {
    waits.push(ms);
    return Promise.resolve();
  },
  probeKey: "gateway-wake-probe",
  tries: 8,
  firstMs: 1_000,
  mostMs: 60_000,
  random: () => 0.5,
});

describe("reconnect after a sleep", () => {
  it("connects before it asks, so that a channel that answers only when connected is reached in one try", async () => {
    const { transport, calls } = accountSocket(0);
    const waits: number[] = [];
    expect(await reconnect(options(transport, waits))).toEqual({
      connected: true,
      tries: 1,
      waited_ms: 0,
    });
    expect(calls).toEqual(["connect", "lookup"]);
    expect(waits).toEqual([]);
  });

  it("a connect that does not open in time is a try that failed: the next try waits longer", async () => {
    const { transport, calls } = accountSocket(2);
    const waits: number[] = [];
    expect(await reconnect(options(transport, waits))).toEqual({
      connected: true,
      tries: 3,
      waited_ms: 3_000,
    });
    expect(waits).toEqual([1_000, 2_000]);
    expect(calls).toEqual(["connect", "connect", "connect", "lookup"]);
  });

  it("an error that is not a wait is thrown, and is not hidden as a channel that is down", async () => {
    // stands in: an account socket whose connect fails with a credential error, so that the error is seen to pass through, not hidden.
    const transport = {
      async connect() {
        throw new GatewayError("ERR_SOMETHING_ELSE", "the credentials cannot be read");
      },
      async lookup() {
        return "absent" as const;
      },
    } as unknown as ChannelTransport;
    await expect(reconnect(options(transport, []))).rejects.toMatchObject({
      code: "ERR_SOMETHING_ELSE",
    });
  });
});

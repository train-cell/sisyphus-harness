/**
 * The WhatsApp channel as its own process, over the played transport, so that a test can end it with SIGKILL. With `GW_HOLD_WORDS` it stops
 * at the reply that has these words: what the reply speaks of is done, the reply is not written down, and the file `GW_HOLD_MARK` says so.
 */
import { writeFileSync } from "node:fs";
import { SimClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { startWhatsapp } from "../../src/whatsapp/channel.ts";
import { played } from "./played-numbers.ts";
import { playedTransport } from "./played-transport.ts";
import { required } from "./points.ts";

const { GW_HOLD_WORDS: words, GW_HOLD_MARK: mark } = process.env;
const system = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });

/** watches: the reply with the words of the test. It is never sent to the kernel; every other call goes to the real kernel as it is. */
const kernel = new Proxy(system, {
  get(target, name) {
    const value: unknown = Reflect.get(target, name, target);
    if (typeof value !== "function") return value;
    if (name !== "call" || words === undefined) return value.bind(target);
    return async (method: string, params: unknown, ...rest: unknown[]) => {
      if (method === "ledger.outbox_enqueue" && JSON.stringify(params).includes(words)) {
        writeFileSync(mark ?? "", "held\n");
        await new Promise(() => undefined);
      }
      return value.call(target, method, params, ...rest);
    };
  },
});

const url = required("GW_CHANNEL_URL");
await startWhatsapp({
  kernel,
  appHome: required("GW_APP_HOME"),
  env: { APP_GATEWAY_MODE: "mock" },
  clock: new SimClock("2026-12-25T07:00:00Z"),
  url,
  transport: playedTransport(url),
  account: played.assistant,
  ownerChat: played.owner,
  rules: played.rules,
  answer: async () => "unused",
  note: (event) => process.stdout.write(`${event.what} ${event.code}\n`),
  pauseMs: 20,
});
process.stdout.write("started\n");

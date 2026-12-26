/**
 * The channel of the plugin as the day test runs it: the socket transport over a stand-in account, the gateway and the outbox worker, built as
 * `startWhatsapp` builds them. It runs in this process, or as a child process (`node day-channel.ts`), so that a test can kill it with SIGKILL
 * at a point of its own choosing. What it writes is what the plugin logs: one line per event, with the code only, never a message or a number.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Clock } from "@harness/cron";
import { SimClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { Allowlist, checkRules } from "../../src/core/allow.ts";
import { type RunningChannel, startChannel } from "../../src/core/channel.ts";
import { Gateway, type GatewayEvent } from "../../src/core/gateway.ts";
import { Lease } from "../../src/core/lease.ts";
import type {
  ChannelTraits,
  ChannelTransport,
  DeliveryResult,
  LookupResult,
  OutboundMessage,
} from "../../src/core/types.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { canonicalId } from "../../src/whatsapp/identity.ts";
import { TRAITS } from "../../src/whatsapp/outgoing.ts";
import { SocketTransport, type WhatsAppSocket } from "../../src/whatsapp/socket.ts";
import { FakeSocket } from "../whatsapp/fake-socket.ts";

export const CHANNEL = "whatsapp";
export const ASSISTANT = "15555550199";
export const OWNER = "15555550100";

export interface DayOptions {
  readonly appHome: string;
  readonly socket: WhatsAppSocket;
  readonly clock: Clock;
  readonly note: (event: GatewayEvent) => void;
  /** When set, the first send is held: after it has gone out, this file is written and nothing else happens until the process is killed. */
  readonly holdMark?: string;
}

export interface DayChannel {
  readonly kernel: KernelClient;
  close(): Promise<void>;
}

/**
 * Holds one send after it went out, so that a kill lands between the send and the note of it. The send itself is the real transport's.
 * watches: the send that went out, a mark file, and then the hold until the process is killed; the answer is the real one.
 */
class HoldingTransport implements ChannelTransport {
  readonly traits: ChannelTraits;
  readonly #inner: SocketTransport;
  readonly #mark: string;
  #held = false;

  constructor(inner: SocketTransport, mark: string) {
    this.#inner = inner;
    this.traits = inner.traits;
    this.#mark = mark;
  }

  connect(): Promise<void> {
    return this.#inner.connect();
  }

  close(): Promise<void> {
    return this.#inner.close();
  }

  async send(message: OutboundMessage, index: number): Promise<DeliveryResult> {
    const result = await this.#inner.send(message, index);
    if (!this.#held) {
      this.#held = true;
      writeFileSync(this.#mark, "sent\n");
      await new Promise(() => undefined);
    }
    return result;
  }

  lookup(key: string): Promise<LookupResult> {
    return this.#inner.lookup(key);
  }

  onMessage(handler: Parameters<SocketTransport["onMessage"]>[0]): void {
    this.#inner.onMessage(handler);
  }
}

/** Starts the channel of the day: the same parts as `startWhatsapp`, with the socket transport. */
export async function startDay(options: DayOptions): Promise<DayChannel> {
  const kernel = await KernelClient.connect({ appHome: options.appHome, as: "system" });
  const account = canonicalId(ASSISTANT) ?? ASSISTANT;
  const rules = checkRules(CHANNEL, {
    allowed_senders: [OWNER],
    groups_enabled: false,
    allowed_groups: [],
    mention: "@assistant",
    max_replies_per_minute: 500,
  });
  const socketTransport = new SocketTransport({ socket: options.socket, account, traits: TRAITS });
  const transport =
    options.holdMark === undefined
      ? socketTransport
      : new HoldingTransport(socketTransport, options.holdMark);
  const lease = (): Lease => new Lease({ kernel, channel: CHANNEL, owner: "whatsapp-day" });
  const gateway = new Gateway({
    kernel,
    channel: CHANNEL,
    account,
    traits: TRAITS,
    allow: new Allowlist({ [CHANNEL]: rules }),
    lease: lease(),
    projects: async () => [{ project_id: "harness", name: "harness" }],
    bindings: [],
    session: { surface: "whatsapp", mode: "ask", model_profile: "default" },
    clock: options.clock,
    answer: async (request) => `answer to ${request.text}`,
    note: options.note,
  });
  const worker = new OutboxWorker({
    kernel,
    transport,
    channel: CHANNEL,
    lease: lease(),
    clock: options.clock,
  });
  const running: RunningChannel = await startChannel({
    transport,
    gateway,
    worker,
    note: options.note,
    pauseMs: 20,
  });
  return {
    kernel,
    close: async () => {
      await running.close();
      kernel.close();
    },
  };
}

/** The child process: the environment says where the home and the account file are, and whether a send is held. */
async function main(): Promise<void> {
  const { APP_HOME, ACCOUNT_FILE, HOLD_MARK } = process.env;
  if (APP_HOME === undefined || ACCOUNT_FILE === undefined) throw new Error("no home is given");
  await startDay({
    appHome: APP_HOME,
    socket: new FakeSocket({ file: ACCOUNT_FILE }),
    clock: new SimClock("2026-12-25T07:00:00Z"),
    note: (event) => {
      // The codes of an event, and never its detail: the detail can hold the text of a message.
      process.stdout.write(`${event.what} ${event.code}\n`);
    },
    ...(HOLD_MARK === undefined ? {} : { holdMark: HOLD_MARK }),
  });
  setInterval(() => undefined, 1 << 30);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

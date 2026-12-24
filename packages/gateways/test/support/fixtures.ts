/** Helpers of the channel tests: messages, rules, and the parts of the gateway put together as a program puts them together. */
import { type Clock, SystemClock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { Allowlist } from "../../src/core/allow.ts";
import { Gateway, type GatewayEvent, type GatewayOptions } from "../../src/core/gateway.ts";
import { Lease } from "../../src/core/lease.ts";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { enqueueReply, replyKey } from "../../src/core/outbox.ts";
import type { ProjectEntry } from "../../src/core/router.ts";
import type { ChannelTraits, OutboundMessage } from "../../src/core/types.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import type { FakeChannel } from "./fake-channel.ts";

export const WORKER = new URL("./worker-main.ts", import.meta.url).pathname;
export const CHANNEL = new URL("./channel-main.ts", import.meta.url).pathname;

export const RULES = {
  allowed_senders: ["owner-1"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 50,
};
export const PROJECTS: readonly ProjectEntry[] = [
  { project_id: "harness", name: "harness" },
  { project_id: "site", name: "site" },
];
export const TRAITS: ChannelTraits = { counts: "graphemes", most: 4_000, settle_ms: 0 };
export const SESSION = { surface: "whatsapp", mode: "ask", model_profile: "default" } as const;

export const inbound = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: "mock",
  account: "assistant-1",
  message_id: "in-1",
  sender_id: "owner-1",
  chat_id: "chat-1",
  chat_kind: "private",
  kind: "text",
  text: "#harness τρέξε τα tests",
  received_at: "2026-12-24T07:00:00Z",
  ...over,
});

export function reply(name: string, chat: string, parts: readonly string[]): OutboundMessage {
  return { channel: "mock", chat_id: chat, parts, idempotency_key: replyKey(name) };
}

export async function enqueue(kernel: KernelClient, message: OutboundMessage): Promise<void> {
  await enqueueReply(kernel, message, new SystemClock());
}

export function transportTo(
  channel: FakeChannel,
  traits: Partial<ChannelTraits> = {},
): MockTransport {
  // stands in: the servers of a real channel, on this computer.
  return new MockTransport({
    url: channel.url,
    timeoutMs: 2_000,
    pollMs: 20,
    traits: { ...TRAITS, ...traits },
  });
}

export const leaseOf = (kernel: KernelClient, owner = "test-gateway"): Lease =>
  new Lease({ kernel, channel: "mock", owner });

export function workerOn(
  kernel: KernelClient,
  channel: FakeChannel,
  more: { clock?: Clock; traits?: Partial<ChannelTraits>; owner?: string; lease?: Lease } = {},
): OutboxWorker {
  return new OutboxWorker({
    kernel,
    transport: transportTo(channel, more.traits),
    channel: "mock",
    lease: more.lease ?? leaseOf(kernel, more.owner),
    clock: more.clock ?? new SystemClock(),
  });
}

/** A gateway with an answer that a test gives. stands in: the run of a model, which has tests of its own. */
export function gatewayOn(
  kernel: KernelClient,
  over: Partial<GatewayOptions> & { rules?: Partial<typeof RULES> } = {},
): Gateway & { readonly events: GatewayEvent[] } {
  const { rules, ...options } = over;
  const events: GatewayEvent[] = [];
  const gateway = new Gateway({
    kernel,
    channel: "mock",
    account: "assistant-1",
    traits: TRAITS,
    allow: new Allowlist({ mock: { ...RULES, ...rules } }),
    lease: leaseOf(kernel),
    projects: async () => PROJECTS,
    bindings: [],
    session: SESSION,
    clock: new SystemClock(),
    answer: async () => "Τα tests πέρασαν. All green.",
    note: (event) => events.push(event),
    ...options,
  });
  return Object.assign(gateway, { events });
}

/** Lets the gateway answer all that can be answered now, and looks again after each answer, as the loop of a channel does. */
export async function answerAll(gateway: Gateway): Promise<void> {
  for (let hasMore = true; hasMore; ) {
    hasMore = false;
    await gateway.start(() => {
      hasMore = true;
    });
    await gateway.idle();
  }
}

export function programEnv(
  appHome: string,
  channel: FakeChannel,
  owner: string,
): Record<string, string> {
  return {
    GW_APP_HOME: appHome,
    GW_CHANNEL_URL: channel.url,
    GW_OWNER: owner,
    NODE_NO_WARNINGS: "1",
  };
}

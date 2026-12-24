/** Helpers of the outbox tests: replies written as the reply code writes them, and the worker's settings. */
import { SystemClock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { enqueueReply, replyKey } from "../../src/core/outbox.ts";
import type { OutboundMessage } from "../../src/core/types.ts";
import type { FakeChannel } from "./fake-channel.ts";

export const WORKER = new URL("./worker-main.ts", import.meta.url).pathname;

export function reply(name: string, chat: string, parts: readonly string[]): OutboundMessage {
  return { channel: "mock", chat_id: chat, parts, idempotency_key: replyKey(name) };
}

export async function enqueue(kernel: KernelClient, message: OutboundMessage): Promise<void> {
  await enqueueReply(kernel, message, new SystemClock());
}

export function transportTo(channel: FakeChannel): MockTransport {
  return new MockTransport({ url: channel.url, timeoutMs: 2_000, pollMs: 20 });
}

export function workerEnv(
  appHome: string,
  channel: FakeChannel,
  owner: string,
): Record<string, string> {
  return {
    GW_APP_HOME: appHome,
    GW_CHANNEL_URL: channel.url,
    GW_OWNER: owner,
    GW_TIMEOUT_MS: "1500",
    NODE_NO_WARNINGS: "1",
  };
}

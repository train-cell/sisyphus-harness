/**
 * One text as the reply of a channel (plan §13): the kernel takes the secrets out, the text is cut into parts that the channel accepts, and
 * each part carries our marker. A reply is named by its key. Whoever writes the same key again, after a stop and in other words, changes
 * nothing: the first one counts.
 */
import type { Clock } from "@harness/cron";
import { type KernelClient, KernelError } from "@harness/protocol";
import { REPLY_PREFIX } from "./echo.ts";
import { enqueueReply } from "./outbox.ts";
import { lengthOf, opensCode, splitAnswer } from "./split.ts";
import type { ChannelTraits } from "./types.ts";

export interface Reply {
  readonly channel: string;
  readonly chat_id: string;
  readonly reply_to?: string;
  readonly text: string;
  /** Of `replyKey`. */
  readonly key: string;
}

/** Each part of an answer carries the marker, so that no part that comes back is taken for a question. */
function partsOf(text: string, traits: ChannelTraits): string[] {
  const marker = lengthOf(`${REPLY_PREFIX}\n`, traits.counts);
  const parts = splitAnswer(text, traits.most - marker, traits.counts);
  return parts.map((part) => `${REPLY_PREFIX}${opensCode(part) ? "\n" : ""}${part}`);
}

/** Writes the reply into the outbox. False when a reply with this key is there already: that one is sent. */
export async function replyOnce(
  kernel: KernelClient,
  { text, key, ...to }: Reply,
  traits: ChannelTraits,
  clock: Clock,
): Promise<boolean> {
  // The kernel takes the stored secrets out of every row. Here it does that before the cut: a part could have one half of a secret.
  const { text: clean } = await kernel.call("trust.redact", { text });
  const message = { ...to, parts: partsOf(clean, traits), idempotency_key: key };
  try {
    return await enqueueReply(kernel, message, clock);
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_COMMAND_CONFLICT") return false;
    throw error;
  }
}

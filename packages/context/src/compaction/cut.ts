/** Where a compaction cuts: the older messages go into the summary, and the newest ones stay letter by letter. */
import { createHash } from "node:crypto";
import type { TokenCounter } from "../counting/counter.ts";
import { ContextError } from "../errors.ts";
import { type ContextMessage, textOf } from "../messages.ts";

/** What a provider writes around a message, at most: its role and the marks of the template. */
const AROUND = 8;
/** The most that a service counts for a picture as it goes out. A model that gets none has a little more room than this says. */
const PICTURE = 3_200;

/** The tokens of each message, as upper bounds. */
export async function sizesOf(
  messages: readonly ContextMessage[],
  counter: TokenCounter,
): Promise<number[]> {
  const sizes: number[] = [];
  for (const message of messages) {
    const counted = await counter.count(textOf(message));
    if (!counted.available) {
      throw new ContextError(
        "ERR_COUNT_UNAVAILABLE",
        `the messages cannot be counted: ${counted.reason}`,
      );
    }
    const pictures = (message.pictures?.length ?? 0) * PICTURE;
    sizes.push(counted.count.upper_bound + pictures + AROUND);
  }
  return sizes;
}

/**
 * How many messages go into the summary, so that the rest has at most `keepTokens`. A result stays with its call: a
 * conversation that begins with a result is refused by every provider.
 */
export function cutAt(
  messages: readonly ContextMessage[],
  sizes: readonly number[],
  keepTokens: number,
): number {
  let cut = messages.length;
  let kept = 0;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    kept += sizes[at] ?? 0;
    if (kept > keepTokens) break;
    if (messages[at]?.role !== "toolResult") cut = at;
  }
  return cut;
}

/**
 * The first line of a summary says which messages it covers. So a handoff that a crash left behind is used again only for
 * the messages that it was written for.
 */
const COVERS = /^<!-- covers (\d{1,9}) messages ([0-9a-f]{64}) -->\n/;

export function coverLine(messages: readonly ContextMessage[]): string {
  const digest = createHash("sha256").update(JSON.stringify(messages)).digest("hex");
  return `<!-- covers ${messages.length} messages ${digest} -->\n`;
}

/** How many of these messages the summary covers, or null when it was written for others. */
export function coveredBy(summary: string, messages: readonly ContextMessage[]): number | null {
  const count = Number(COVERS.exec(summary)?.[1] ?? Number.NaN);
  if (!Number.isInteger(count) || count < 1 || count > messages.length) return null;
  return summary.startsWith(coverLine(messages.slice(0, count))) ? count : null;
}

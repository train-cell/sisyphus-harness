/**
 * A compaction (plan 7.3, H6). The older messages become a summary, the newest ones stay, and the ten pinned fields stand
 * outside of the summary word for word. The steps are in an order that makes a crash harmless:
 *
 * 1. The summary is written and checked. Nothing is stored yet, so a bad summary leaves nothing behind.
 * 2. The state is read and the handoff is saved. The kernel keeps one for each session and epoch, so whoever comes second,
 *    after a crash or at the same moment, goes on with the stored one.
 * 3. The new conversation is built from the stored handoff and compared with the state as it is now.
 * 4. The difference is recorded with the snapshot of the turn, and only then the new conversation is given out.
 *
 * Until the end the conversation from before is untouched, and it stays valid when anything fails.
 */
import { type ContractTypes, canonicalJson, decode } from "@harness/protocol";
import { Conversation } from "../conversation.ts";
import type { TokenCounter } from "../counting/counter.ts";
import { ContextError } from "../errors.ts";
import type { StablePrefix } from "../prefix/prefix.ts";
import type { ContextUsage } from "../slots/reserve.ts";
import { differences, PINNED_FIELDS, type PinnedState } from "../state.ts";
import { coveredBy, coverLine, cutAt, sizesOf } from "./cut.ts";
import { lostFacts, MOST_FAILURES, openFailures } from "./facts.ts";
import type { Handoff, HandoffStore } from "./handoffs.ts";
import { isNewTaskNote } from "./new-task.ts";
import type { CompactionDiff, SnapshotStore } from "./snapshots.ts";
import { heldFields, readStateMessage, stateMessage } from "./state-message.ts";
import { MOST_SUMMARY_CHARS, type SummaryWriter } from "./summary.ts";

/** The points of a compaction, in order. A surface shows them, and a test kills the program at each. */
export const COMPACTION_STEPS = [
  "started",
  "summarized",
  "handoff-saved",
  "compared",
  "recorded",
] as const;
export type CompactionStep = (typeof COMPACTION_STEPS)[number];

export interface CompactionPorts {
  /** Reads the ten fields from where they really live: the contract, git and the open checks. Never from the messages. */
  readonly readState: () => Promise<PinnedState>;
  readonly handoffs: HandoffStore;
  readonly snapshots: SnapshotStore;
  readonly counter: TokenCounter;
  readonly writer: SummaryWriter;
  readonly onStep?: (step: CompactionStep) => void | Promise<void>;
  readonly signal?: AbortSignal;
}

export interface CompactionInput {
  readonly conversation: Conversation;
  /** The turn that the snapshot of this compaction gets. */
  readonly turnIndex: number;
  /** The newest messages that stay as they are, in tokens. */
  readonly keepTokens: number;
  readonly maxSummaryChars?: number;
  /** Files of the project and notes as they are now. Without it the prefix stays, and with it the cache. */
  readonly prefix?: StablePrefix;
  readonly tokenizerProfileId: string;
  /** The room of each part after the compaction. The part of the conversation is counted here. */
  readonly usage: ContextUsage;
}

/** Who was asked for the summary. The rules write it also when the model that was asked has given none that can be used. */
export type SummaryKind = "model" | "rules";

export type CompactionResult =
  | {
      readonly outcome: "compacted";
      readonly conversation: Conversation;
      readonly handoff: Handoff;
      readonly diff: CompactionDiff;
      readonly beforeTokens: number;
      readonly afterTokens: number;
      /** Absent when the one who started the compaction does not say it. */
      readonly summary?: SummaryKind;
    }
  | {
      readonly outcome: "rejected";
      /** The conversation from before. It goes on. */
      readonly conversation: Conversation;
      readonly code: string;
      /** What is missing or different, by name. */
      readonly lost: readonly string[];
      readonly diff: CompactionDiff | null;
      readonly summary?: SummaryKind;
    };

/** Tries for the next free epoch when others compact the same session at the same moment. */
const MOST_TRIES = 5;

export async function compact(
  input: CompactionInput,
  ports: CompactionPorts,
): Promise<CompactionResult> {
  const { conversation } = input;
  const { signal = new AbortController().signal } = ports;
  const step = async (name: CompactionStep) => {
    signal.throwIfAborted();
    await ports.onStep?.(name);
  };
  const reject = (
    code: string,
    lost: readonly string[] = [],
    diff: CompactionDiff | null = null,
  ): CompactionResult => ({ outcome: "rejected", conversation, code, lost, diff });

  await step("started");
  const { messages } = conversation;
  const sizes = await sizesOf(messages, ports.counter);
  const beforeTokens = sum(sizes);
  const cut = cutAt(messages, sizes, input.keepTokens);
  if (cut === 0) return reject("ERR_NOTHING_TO_COMPACT");

  let handoff = await leftBehind(await latestOf(conversation, ports), conversation, ports);
  if (handoff === null) {
    const older = messages.slice(0, cut);
    const open = openFailures(older, messages.slice(cut));
    const failures = open.slice(-MOST_FAILURES);
    const moreFailures = open.length - failures.length;
    const pinned = await readState(ports);
    const maxChars = Math.min(input.maxSummaryChars ?? MOST_SUMMARY_CHARS, MOST_SUMMARY_CHARS);
    let summary: string;
    try {
      summary = await ports.writer(
        { messages: older, pinned, failures, moreFailures, maxChars },
        signal,
      );
    } catch (error) {
      // A mark of a literal that was changed: the text is not what the messages said.
      if (error instanceof ContextError) return reject(error.code);
      throw error;
    }
    await step("summarized");
    if (summary.trim() === "") return reject("ERR_SUMMARY_EMPTY");
    if (summary.length > MOST_SUMMARY_CHARS) return reject("ERR_SUMMARY_TOO_LONG");
    const lost = lostFacts(summary, failures);
    if (lost.length > 0) return reject("ERR_SUMMARY_LOST", lost);
    const text = coverLine(older) + summary;
    const [size = 0] = await sizesOf([stateMessage(1, pinned, text, 0)], ports.counter);
    if (size + sum(sizes.slice(cut)) >= beforeTokens) return reject("ERR_NO_GAIN");
    handoff = await saveHandoff(conversation, text, ports);
  }
  await step("handoff-saved");

  // Also the winner of a race and the one before a crash wrote for exactly these messages, else it is not used.
  const covered = coveredBy(handoff.summary, messages);
  if (covered === null) return reject("ERR_HANDOFF_FOREIGN");
  const state = stateMessage(
    handoff.epoch,
    handoff.pinned,
    handoff.summary,
    Date.parse(handoff.createdAt),
  );
  const next = new Conversation({
    ...conversation.setup,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    sessionId: conversation.sessionId,
    epoch: handoff.epoch,
    // The state is the one of now, so what a note said about an older one is over.
    messages: [state, ...messages.slice(covered).filter((message) => !isNewTaskNote(message))],
  });
  const live = await readState(ports);
  const diff = comparePinned(next, live, covered);
  await step("compared");
  const nextSizes = await sizesOf(next.messages, ports.counter);
  const record = {
    turnIndex: input.turnIndex,
    tokenizerProfileId: input.tokenizerProfileId,
    pinned: live,
    diff,
  };
  if (!diff.all_pinned_match) {
    // The context that goes on is the old one, and the difference is recorded with it.
    const usage = { ...input.usage, history: beforeTokens };
    await ports.snapshots.save({ ...record, conversation, usage });
    await step("recorded");
    return reject("ERR_PINNED_LOST", diff.mismatched_fields, diff);
  }
  const afterTokens = sum(nextSizes);
  const usage = { ...input.usage, history: afterTokens };
  await ports.snapshots.save({ ...record, conversation: next, usage });
  await step("recorded");
  return { outcome: "compacted", conversation: next, handoff, diff, beforeTokens, afterTokens };
}

const sum = (numbers: readonly number[]) => numbers.reduce((total, size) => total + size, 0);

async function readState(ports: CompactionPorts): Promise<PinnedState> {
  return decode("PinnedSessionState", await ports.readState());
}

const latestOf = ({ sessionId }: Conversation, ports: CompactionPorts) =>
  ports.handoffs.latest(sessionId);

/** `latest`, when it was saved for these messages and never came into use: its writer died, or is writing beside us now. */
async function leftBehind(
  latest: Handoff | null,
  conversation: Conversation,
  ports: CompactionPorts,
): Promise<Handoff | null> {
  if (latest === null || latest.epoch <= conversation.epoch) return null;
  if (coveredBy(latest.summary, conversation.messages) === null) return null;
  // Its state is older than its messages when something has changed since. Then it helps nobody.
  return differences(latest.pinned, await readState(ports)).length === 0 ? latest : null;
}

/**
 * Saves the handoff for the next free epoch. When another compaction of the same messages was faster, its handoff is the
 * one. The state is read right before the write, because writing a summary takes a while.
 */
async function saveHandoff(
  conversation: Conversation,
  summary: string,
  ports: CompactionPorts,
): Promise<Handoff> {
  const { sessionId } = conversation;
  for (let tries = 0; tries < MOST_TRIES; tries += 1) {
    // One read answers both questions. Between two reads another one could save its handoff, and this one would take the
    // epoch after it: two handoffs for the same messages.
    const latest = await latestOf(conversation, ports);
    const faster = await leftBehind(latest, conversation, ports);
    if (faster !== null) return faster;
    const epoch = Math.max(conversation.epoch, latest?.epoch ?? 0) + 1;
    const pinned = await readState(ports);
    const saved = await ports.handoffs.save({ sessionId, epoch, pinned, summary });
    if (saved !== null) return saved;
  }
  throw new ContextError("ERR_COMPACTION_BUSY", "too many others compact this session now");
}

/** `PostCompact`: every pinned field in the new conversation against the state as it is now, word for word. */
export function comparePinned(
  conversation: Conversation,
  live: PinnedState,
  summarizedItems: number,
): CompactionDiff {
  const state = readStateMessage(conversation.messages[0]);
  const fields = differences(heldFields(state), live);
  // The fields say what is wrong. The text itself has to be the same too, which is "word for word".
  const same = state?.pinnedText === canonicalJson(live);
  const mismatched = !same && fields.length === 0 ? PINNED_FIELDS : fields;
  const diff: ContractTypes["CompactionDiff"] = {
    all_pinned_match: same && fields.length === 0,
    mismatched_fields: [...mismatched],
    // intentionally fixed: every message before the cut goes to the writer of the summary
    dropped_items: 0,
    summarized_items: summarizedItems,
  };
  return decode("CompactionDiff", diff);
}

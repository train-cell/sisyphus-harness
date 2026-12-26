/**
 * The conversation of a run between its turns (plan 7.3, H6). Before each request the context is kept as the snapshot of the turn, so a
 * person can go back to it, and when the window fills up to the point of the policy it is compacted.
 */
import {
  BackgroundCompaction,
  type CompactionInput,
  type CompactionPolicy,
  type CompactionPorts,
  type CompactionResult,
  type CompactionStep,
  type ContextFlags,
  type ContextMessage,
  Conversation,
  compact,
  compactWhenFull,
  extractSummary,
  KernelCounter,
  KernelEvidence,
  KernelHandoffs,
  KernelSnapshots,
  languageAfter,
  type PinnedState,
  Room,
  readStateMessage,
  rulesIn,
  type SharedLook,
  type StablePrefix,
  type SummaryWriter,
} from "@harness/context";
import { HookError } from "@harness/hooks";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { ContextDoor, ModelInfo, ShortenWishes, TaskContract } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { decisionsIn } from "./decisions.ts";

export interface RunContextOptions {
  readonly system: Pick<KernelClient, "call">;
  readonly contract: TaskContract;
  readonly model: ModelInfo;
  /** What works for this model: when it is time to shorten the conversation. */
  readonly profile: ContractTypes["ProfileSettings"];
  readonly flags: ContextFlags;
  readonly prefix: StablePrefix;
  readonly look: SharedLook;
  /** Whether the record of this run keeps a text with this handle. */
  readonly isKept: (handle: string) => boolean;
  readonly note: (text: string) => void;
  /** The turns that the session had before this run. A session counts its turns through all its runs. */
  readonly firstTurn: number;
  /** The hooks that ran in a turn of this run, turn 0 being everything before the first request. */
  readonly hooksIn: (turn: number) => readonly ContractTypes["HookExecution"][];
  /** Before each request: how full the window is, and the policy that decides about it. */
  readonly onRoom?: (room: Room, policy: CompactionPolicy) => void;
  /** The oldest messages are gone, and a summary stands in their place. */
  readonly onShortened?: () => void;
  /** What the model has before it in the next request, without the prompt. */
  readonly onMessages?: (messages: readonly ContextMessage[]) => void;
  /** What a person has asked for: the conversation made shorter now, however full the window is. */
  readonly wishes: Pick<ShortenWishes, "waiting" | "done">;
  /** Writes the summary of a compaction beside the conversation. Without it the rules do. */
  readonly writer?: SummaryWriter;
  /** Hears each step of a compaction in this turn: the hooks before and after it (plan H5, H6). It throws to refuse the compaction. */
  readonly stepsOf?: (turn: number, signal: AbortSignal) => (step: CompactionStep) => Promise<void>;
}

export interface RunContext {
  readonly door: ContextDoor;
  /** The run is over: nobody needs a summary that is still being written. */
  close(): void;
}

/** After a compaction the newest messages fill at most this part of the window. */
const KEEP = 0.25;
const MOST_CHANGED = 10_000;
/** What a provider writes around a message, at most. */
const AROUND = 8;

export function runContext(options: RunContextOptions): RunContext {
  const { system, contract, model, flags, prefix, note, firstTurn } = options;
  const counter = new KernelCounter(system, model.id);
  // A snapshot is taken before the request of its turn, so it has the hooks that led to it: the ones of the turn before.
  const snapshots = new KernelSnapshots(
    system,
    new KernelEvidence(system),
    (index) => options.hooksIn(index - firstTurn - 1),
    options.isKept,
  );
  const handoffs = new KernelHandoffs(system);
  const policy: CompactionPolicy = {
    trigger_ratio: options.profile.compaction_point_ratio,
    template_id: "handoff-1",
    procedural_allowance_tokens: options.profile.procedural_allowance_tokens,
  };
  /** Sizes by the message itself: the loop hands the same objects over again. */
  const sizes = new WeakMap<object, number>();
  let prefixTokens: number | null = null;
  let isTold = false;

  const count = async (text: string) => {
    const counted = await counter.count(text);
    // Without a count of the kernel the letters are one: more than any tokenizer makes of them.
    return counted.available ? counted.count.upper_bound : Buffer.byteLength(text);
  };
  const sizeOf = async (message: ContextMessage) => {
    const known = sizes.get(message);
    if (known !== undefined) return known;
    const size = (await count(JSON.stringify(message.content))) + AROUND;
    sizes.set(message, size);
    return size;
  };
  const beside = flags.isOn("background_compaction")
    ? new BackgroundCompaction({
        writer: options.writer ?? extractSummary,
        note,
        onStart: () => flags.fired("background_compaction"),
      })
    : null;

  const door: ContextDoor = async ({ turn, messages: given, signal }) => {
    // The prompt stands in front of the conversation and is no part of it: nothing shortens or changes it.
    const prompt = given.filter(({ role }) => role === "system");
    const messages = given.filter(({ role }) => role !== "system") as readonly ContextMessage[];
    options.onMessages?.(messages);
    // A rule that woke up holds for the whole session, so it goes on in the pinned state when its message is summarized.
    const constraints = rulesIn(messages).map(({ line }) => line);
    const key_decisions = decisionsIn(messages);
    const readState = async () => {
      const state = await stateOf(options);
      const active_constraints = [...state.active_constraints, ...constraints];
      return { ...state, key_decisions, active_constraints };
    };
    const conversation = new Conversation({
      sessionId: contract.session_id,
      epoch: readStateMessage(messages[0])?.epoch ?? 0,
      model,
      effort: null,
      prefix,
      messages,
    });
    prefixTokens ??= await count(`${JSON.stringify(prefix.tools)}\n${prefix.text}`);
    let history = 0;
    for (const message of messages) history += await sizeOf(message);
    const usage = {
      system: prefixTokens,
      procedural: 0,
      working: 0,
      skills: 0,
      history,
      output_reserve: model.maxOutputTokens,
    };
    const profile = (await counter.profile())?.profile.profile_id ?? "estimate-without-tokenizer";
    const used = prefixTokens + history + model.maxOutputTokens;
    const window = model.contextWindow;
    const budgets = { ...usage, history: Math.max(history, window - used + history) };
    const room = new Room({
      window,
      budgets,
      usage,
      left: window - used,
      included: [],
      omitted: [],
    });
    options.onRoom?.(room, policy);
    const input = {
      conversation,
      turnIndex: firstTurn + turn,
      keepTokens: Math.floor(window * KEEP),
      tokenizerProfileId: profile,
      usage,
    };
    const onStep = options.stepsOf?.(turn, signal);
    const ports = {
      ...{ readState, handoffs, snapshots, counter, signal },
      ...(onStep === undefined ? {} : { onStep }),
    };
    const wishes = await options.wishes.waiting();
    const compacting =
      wishes.length > 0
        ? shortened(input, history, ports)
        : beside === null
          ? compactWhenFull({ flags, room, policy }, input, ports)
          : beside.atBorder({ room, policy, input, ports });
    const compacted = await compacting.catch((error): CompactionResult => {
      // Nothing is stored yet when a hook refuses, so the run goes on with the conversation as it is.
      if (signal.aborted || !(error instanceof HookError)) throw error;
      return { outcome: "rejected", conversation, code: error.code, lost: [], diff: null };
    });
    await options.wishes.done(wishes);
    if (compacted?.outcome === "compacted") {
      options.onShortened?.();
      options.onMessages?.(compacted.conversation.messages);
      note(
        `the conversation was shortened: ${compacted.beforeTokens} → ${compacted.afterTokens} tokens`,
      );
      return [...prompt, ...(compacted.conversation.messages as unknown as typeof given)];
    }
    if (compacted !== null) {
      // The request goes out all the same: the sizes are counted, and only the model knows its own limit.
      const isFull = room.left < 0;
      const full = `. With room for an answer it is larger than the window of the model (${window} tokens), so the model may refuse it`;
      note(`the conversation could not be shortened (${compacted.code})${isFull ? full : ""}`);
    }
    try {
      const pinned = await readState();
      await snapshots.save({
        conversation,
        turnIndex: firstTurn + turn,
        tokenizerProfileId: profile,
        usage,
        pinned,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      // The run itself does not need the snapshot. Somebody who wants to go back to this turn does.
      if (!isTold) note(`this turn cannot be gone back to: ${(error as Error).message}`);
      isTold = true;
    }
    return null;
  };
  return {
    close: () => beside?.stop(),
    door: async (at) => {
      try {
        return await door(at);
      } catch (error) {
        // The receipt has only a word for it.
        if (!at.signal.aborted)
          note(`the context of turn ${at.turn} failed: ${(error as Error).message}`);
        throw error;
      }
    },
  };
}

/**
 * The compaction that a person has asked for. The rules write the summary, so the same conversation gives the same one, and no model is
 * paid for it. At most the newer half stays as it is: a short conversation would otherwise stay whole.
 */
async function shortened(
  input: CompactionInput,
  history: number,
  ports: Omit<CompactionPorts, "writer">,
): Promise<CompactionResult> {
  const keepTokens = Math.min(input.keepTokens, Math.floor(history / 2));
  try {
    return await compact({ ...input, keepTokens }, { ...ports, writer: extractSummary });
  } catch (error) {
    if (ports.signal?.aborted) throw error;
    // The run did not need it: it goes on with the conversation as it is, and says why.
    const { conversation } = input;
    return { outcome: "rejected", conversation, code: codeOf(error), lost: [], diff: null };
  }
}

type Language = ContractTypes["LanguagePreference"];

/** The language of a text without a word about the language. */
export function languageOf(text: string): Language {
  const greek = text.match(/\p{Script=Greek}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  // Code and names are Latin in a Greek text too, so a third is enough.
  return languageAfter(text, greek * 2 >= latin && greek > 0 ? "el" : "en");
}

async function stateOf({ contract, look }: RunContextOptions): Promise<PinnedState> {
  const state = await look.read();
  return {
    project_id: contract.project.project_id,
    repo_root: contract.project.root,
    git_branch: state?.branch ?? null,
    git_head_sha: state?.head ?? null,
    active_contract: contract,
    open_acs: contract.acceptance_checks.map(({ check_id }) => check_id),
    modified_files: [...(state?.changed ?? [])].slice(0, MOST_CHANGED),
    key_decisions: [],
    language_preference: languageOf(contract.goal),
    active_constraints: [
      contract.mode === "plan"
        ? "Nothing may be changed."
        : `May change: ${contract.editable_scope.join(", ")}`,
    ],
  };
}

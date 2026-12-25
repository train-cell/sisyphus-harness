/**
 * The conversation of a run between its turns (plan 7.3, H6). Before each request the context is kept as the snapshot of the turn, so a
 * person can go back to it, and when the window fills up to the point of the policy it is compacted.
 */
import {
  BackgroundCompaction,
  type CompactionPolicy,
  type CompactionResult,
  type ContextFlags,
  type ContextMessage,
  Conversation,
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
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type {
  ContextDoor,
  ModelInfo,
  RunTrace,
  SpanAttributes,
  TaskContract,
} from "@harness/runtime";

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
  /** Writes the summary of a compaction beside the conversation. Without it the rules do. */
  readonly writer?: SummaryWriter;
  /** Where the spans of the counts, of the context and of a compaction go (plan §15). Without it nothing is written. */
  readonly trace?: RunTrace;
}

export interface RunContext {
  readonly door: ContextDoor;
  /** The run is over: nobody needs a summary that is still being written. */
  close(): void;
}

/** A size of text in tokens. `exact` is false for a bound that a tokenizer did not count. */
interface Sized {
  readonly tokens: number;
  readonly exact: boolean;
}

/** The span of a compaction, from its one result: what it did, and what it checked (plan §15). */
function compactionAttributes(
  result: CompactionResult,
  triggerRatio: number,
  trigger: "window" | "background",
): SpanAttributes {
  const compacted = result.outcome === "compacted";
  return {
    outcome: result.outcome,
    code: result.outcome === "rejected" ? result.code : null,
    trigger,
    trigger_ratio: triggerRatio,
    before_tokens: compacted ? result.beforeTokens : null,
    after_tokens: compacted ? result.afterTokens : null,
    handoff_id: compacted ? result.handoff.handoffId : null,
    recall_verified: result.diff?.all_pinned_match ?? null,
    summary_model_asked: result.summary === undefined ? null : result.summary === "model",
  };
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
  const sizes = new WeakMap<object, Sized>();
  let prefixSize: Sized | null = null;
  let isTold = false;

  const count = async (text: string): Promise<Sized> => {
    const counted = await counter.count(text);
    // Without a count of the kernel the letters are one: more than any tokenizer makes of them.
    if (!counted.available) return { tokens: Buffer.byteLength(text), exact: false };
    return { tokens: counted.count.upper_bound, exact: counted.count.method === "exact" };
  };
  const sizeOf = async (message: ContextMessage): Promise<Sized> => {
    const known = sizes.get(message);
    if (known !== undefined) return known;
    const counted = await count(JSON.stringify(message.content));
    const size = { tokens: counted.tokens + AROUND, exact: counted.exact };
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
    // A rule that woke up holds for the whole session, so it goes on in the pinned state when its message is summarized.
    const constraints = rulesIn(messages).map(({ line }) => line);
    const readState = async () => {
      const state = await stateOf(options);
      return { ...state, active_constraints: [...state.active_constraints, ...constraints] };
    };
    const conversation = new Conversation({
      sessionId: contract.session_id,
      epoch: readStateMessage(messages[0])?.epoch ?? 0,
      model,
      effort: null,
      prefix,
      messages,
    });
    // The spans of this request: its count, and the slots that the count filled. Begun here, written once the sizes are known.
    const endCount = options.trace?.note("harness.tokenizer.count", turn, { model_id: model.id });
    const endContext = options.trace?.note("harness.context.append", turn, {});
    prefixSize ??= await count(`${JSON.stringify(prefix.tools)}\n${prefix.text}`);
    let history = 0;
    let exact = prefixSize.exact;
    for (const message of messages) {
      const size = await sizeOf(message);
      history += size.tokens;
      exact &&= size.exact;
    }
    const systemTokens = prefixSize.tokens;
    const usage = {
      system: systemTokens,
      procedural: 0,
      working: 0,
      skills: 0,
      history,
      output_reserve: model.maxOutputTokens,
    };
    const profile = (await counter.profile())?.profile.profile_id ?? "estimate-without-tokenizer";
    endCount?.({
      profile_id: profile,
      predicted_tokens: systemTokens + history,
      method: exact ? "exact" : "estimated",
    });
    endContext?.({
      system_tokens: systemTokens,
      history_tokens: history,
      total_tokens: systemTokens + history,
    });
    const used = systemTokens + history + model.maxOutputTokens;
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
    const ports = { readState, handoffs, snapshots, counter, signal };
    const endCompaction = options.trace?.note("harness.compaction", turn, {});
    const compacted =
      beside === null
        ? await compactWhenFull({ flags, room, policy }, input, ports)
        : await beside.atBorder({ room, policy, input, ports });
    // The one result of a compaction gives its span, whoever began it. No result, no span.
    if (compacted !== null)
      endCompaction?.(
        compactionAttributes(
          compacted,
          policy.trigger_ratio,
          beside === null ? "window" : "background",
        ),
      );
    if (compacted?.outcome === "compacted") {
      note(
        `the conversation was shortened: ${compacted.beforeTokens} → ${compacted.afterTokens} tokens`,
      );
      return [...prompt, ...(compacted.conversation.messages as unknown as typeof given)];
    }
    if (compacted !== null) note(`the conversation could not be shortened (${compacted.code})`);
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

/**
 * The conversation of a run between its turns (plan 7.3, H6). Before each request the context is kept as the snapshot of the turn, so a
 * person can go back to it, and when the window fills up to the point of the policy it is compacted.
 */
import {
  BackgroundCompaction,
  CALIBRATED_PROFILE,
  type CompactionInput,
  type CompactionPolicy,
  type CompactionPorts,
  type CompactionResult,
  type CompactionStep,
  type Complete,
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
  modelOrRules,
  type PinnedState,
  PLAIN_PROFILE,
  Room,
  readStateMessage,
  rulesIn,
  type SharedLook,
  type StablePrefix,
  type StateOfTask,
  type SummaryWriter,
  type TextClass,
} from "@harness/context";
import { HookError } from "@harness/hooks";
import type { CalibratedModel, ContractTypes, KernelClient } from "@harness/protocol";
import {
  type AskAside,
  type ContextDoor,
  type Fewer,
  fewerPictures,
  type History,
  type ModelInfo,
  type RunTrace,
  type ShortenWishes,
  type SpanAttributes,
  sentOf,
  type TaskContract,
} from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { decisionsIn } from "./decisions.ts";
import { withoutMark } from "./reply.ts";

export interface RunContextOptions {
  readonly system: Pick<KernelClient, "call">;
  readonly contract: TaskContract;
  readonly model: ModelInfo;
  /** Exactly this model, as its server says who it is: what was learned about another version does not count for it. */
  readonly exact: CalibratedModel;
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
  readonly wishes: Pick<ShortenWishes, "wanted" | "done">;
  /** Where the spans of the counts, of the context and of a compaction go (plan §15). Without it nothing is written. */
  readonly trace?: RunTrace;
  /** The list of the skills as it stands in the prompt, for its size in the trace. */
  readonly skillCatalog?: string;
  /** Hears each step of a compaction in this turn: the hooks before and after it (plan H5, H6). It throws to refuse the compaction. */
  readonly stepsOf?: (turn: number, signal: AbortSignal) => (step: CompactionStep) => Promise<void>;
}

export interface RunContext {
  readonly door: ContextDoor;
  /** The run is over: nobody needs a summary that is still being written. */
  close(): void;
}

/**
 * How tokens were counted, the best way first (plan §15): by the tokenizer file of the model, from the letters with the margin that was
 * measured for them, or as one for each byte, which is more than any tokenizer makes of them.
 */
const WAYS = ["hf_json", "calibrated", "bytes"] as const;
type Way = (typeof WAYS)[number];
const worse = (one: Way, other: Way): Way =>
  WAYS.indexOf(one) > WAYS.indexOf(other) ? one : other;
/** The profiles of a count that no tokenizer file has made. */
const WITHOUT_FILE: readonly string[] = [PLAIN_PROFILE, CALIBRATED_PROFILE];

/** A size of text in tokens, and how it was counted. */
interface Sized {
  readonly tokens: number;
  readonly way: Way;
}

/** The span of a compaction, from its one result: what it did, and what it checked (plan §15). */
function compactionAttributes(
  result: CompactionResult,
  triggerRatio: number,
  trigger: "window" | "background" | "asked",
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

type Asked = Parameters<ContextDoor>[0];

/** After a compaction the newest messages fill at most this part of the window. */
const KEEP = 0.25;
const MOST_CHANGED = 10_000;
/** What a provider writes around a message, at most. */
const AROUND = 8;

export function runContext(options: RunContextOptions): RunContext {
  const { system, contract, model, flags, prefix, note, firstTurn } = options;
  const isLearning = flags.isOn("calibrated_counts");
  const counter = new KernelCounter(system, model.id, isLearning ? options.exact : null);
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
  let sizes = new WeakMap<object, Sized>();
  /** How the newest text without a tokenizer file was counted. Null before the first one. */
  let learned: string | null = null;
  let prefixSize: Sized | null = null;
  let catalogTokens: number | null = null;
  /** The messages of the request before, in this run. */
  let sent = new WeakSet<object>();
  let isFirst = true;
  let isTold = false;

  const count = async (text: string, textClass?: TextClass): Promise<Sized> => {
    const counted = await counter.count(text, textClass === undefined ? {} : { textClass });
    if (!counted.available) return { tokens: Buffer.byteLength(text), way: "bytes" };
    const { upper_bound, profile_id } = counted.count;
    const hasFile = !WITHOUT_FILE.includes(profile_id);
    if (!hasFile) learned = profile_id;
    return { tokens: upper_bound, way: hasFile ? "hf_json" : "calibrated" };
  };
  const countPrefix = async (): Promise<Sized> => {
    const tools = JSON.stringify(prefix.tools);
    if (!isLearning) return count(`${tools}\n${prefix.text}`);
    // The tools are a kind of text of their own, and what was learned about them is not true for the prompt.
    const [ofTools, ofText] = [await count(tools, "tool_schema"), await count(prefix.text)];
    return { tokens: ofTools.tokens + ofText.tokens, way: worse(ofTools.way, ofText.way) };
  };
  const sizeOf = async (message: ContextMessage): Promise<Sized> => {
    const known = sizes.get(message);
    if (known !== undefined) return known;
    const counted = await count(JSON.stringify(message.content));
    const size = { ...counted, tokens: counted.tokens + AROUND };
    sizes.set(message, size);
    return size;
  };
  const forPicture = model.mostTokensPerPicture ?? 0;
  // What a request asks for, and not the longest answer of the model: that one can be as long as half of its window.
  const forAnswer = Math.min(
    options.profile.output_limits.max_output_tokens,
    model.maxOutputTokens,
  );
  /** Asks the model of the run, as the runtime allows it in the turn of now. */
  let ask: AskAside | null = null;
  const askModel: Complete = async (question, signal) => {
    if (ask === null) throw new TypeError("no request has begun");
    return ask(question, signal);
  };
  const onRules = (code: string) =>
    note(`the model could not write the summary (${code}), so the rules have written it`);
  const byModel = modelOrRules(askModel, onRules);
  const beside = flags.isOn("background_compaction")
    ? new BackgroundCompaction({
        ...(flags.isOn("model_summary")
          ? {
              asks: "model" as const,
              writer: (input, signal) => {
                flags.fired("model_summary");
                return byModel(input, signal);
              },
            }
          : { writer: extractSummary }),
        note,
        onStart: () => flags.fired("background_compaction"),
      })
    : null;

  const door: ContextDoor = async ({ turn, messages: given, ask: asks, signal }) => {
    ask = asks;
    counter.nextRequest();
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
    // The spans of this request: its count, and the slots that the count filled. Begun here, written once the sizes are known.
    const endCount = options.trace?.note("harness.tokenizer.count", turn, { model_id: model.id });
    const endContext = options.trace?.note("harness.context.append", turn, {});
    const all = async () => {
      prefixSize ??= await countPrefix();
      const found = { system: prefixSize.tokens, history: 0, appended: 0, way: prefixSize.way };
      // Only the newest pictures go along, so an older one weighs nothing.
      const going: ReadonlySet<unknown> = forPicture === 0 ? new Set() : sentOf(given);
      for (const message of messages) {
        const size = await sizeOf(message);
        const pictures = (message.pictures ?? []).filter((one) => going.has(one)).length;
        const tokens = size.tokens + pictures * forPicture;
        found.history += tokens;
        if (!sent.has(message)) found.appended += tokens;
        found.way = worse(found.way, size.way);
      }
      return found;
    };
    const before = learned;
    let counted = await all();
    // The model has begun to count in another way, or enough was learned meanwhile. The sizes from before are of the other way.
    if (isLearning && before !== null && learned !== before) {
      [sizes, prefixSize] = [new WeakMap(), null];
      counted = await all();
    }
    const { system: systemTokens, history, appended, way } = counted;
    sent = new WeakSet(messages);
    const usage = {
      system: systemTokens,
      procedural: 0,
      working: 0,
      skills: 0,
      history,
      output_reserve: forAnswer,
    };
    const profile = (await counter.profile())?.profile.profile_id ?? learned ?? PLAIN_PROFILE;
    if (profile === CALIBRATED_PROFILE) flags.fired("calibrated_counts");
    endCount?.({
      profile_id: profile,
      predicted_tokens: systemTokens + history,
      method: way,
    });
    if (endContext !== undefined) {
      const { skillCatalog = "" } = options;
      catalogTokens ??= skillCatalog === "" ? 0 : (await count(skillCatalog)).tokens;
      endContext({
        system_tokens: systemTokens,
        history_tokens: history,
        total_tokens: systemTokens + history,
        appended_tokens: appended,
        skill_catalog_tokens: catalogTokens,
        prefix_sha256: prefix.sha256,
        // A worker has one prefix, so only its first request can begin in another way than the one before it. That one is of another
        // run, or of a worker that is gone.
        prefix_changed: isFirst
          ? await snapshots.beganOtherwise(conversation, firstTurn + turn - 1)
          : false,
      });
    }
    isFirst = false;
    const used = systemTokens + history + forAnswer;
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
    const { ids: wishes, words } = await options.wishes.wanted();
    // Pictures are the heaviest and are found again, so the older ones leave before a word is made shorter, or the model refuses all of it.
    const point = flags.isOn("compaction") ? window * policy.trigger_ratio : window + 1;
    const fewer =
      room.used >= point && wishes.length === 0 && forPicture > 0
        ? withoutPictures(given, room.used - point, forPicture)
        : null;
    if (fewer !== null) {
      note(leftText(fewer.left));
      return (await door({ turn, messages: fewer.messages, ask: asks, signal })) ?? fewer.messages;
    }
    const endCompaction = options.trace?.note("harness.compaction", turn, {});
    const compacting =
      wishes.length > 0
        ? shortened(input, history, ports, words)
        : beside === null
          ? compactWhenFull({ flags, room, policy, model: askModel, onRules }, input, ports)
          : beside.atBorder({ room, policy, input, ports });
    const compacted = await compacting.catch((error): CompactionResult => {
      // Nothing is stored yet when a hook refuses, so the run goes on with the conversation as it is.
      if (signal.aborted || !(error instanceof HookError)) throw error;
      return { outcome: "rejected", conversation, code: error.code, lost: [], diff: null };
    });
    await options.wishes.done(wishes);
    // The one result of a compaction gives its span, whoever began it. No result, no span.
    if (compacted !== null)
      endCompaction?.(
        compactionAttributes(
          compacted,
          policy.trigger_ratio,
          wishes.length > 0 ? "asked" : beside === null ? "window" : "background",
        ),
      );
    if (compacted?.outcome === "compacted") {
      sent = new WeakSet(compacted.conversation.messages);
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
      // Nothing went wrong when a summary would have been as long as the words themselves.
      const isShort =
        compacted.code === "ERR_NO_GAIN" || compacted.code === "ERR_NOTHING_TO_COMPACT";
      const why = isShort
        ? "the conversation stays as it is: a summary of it would save nothing"
        : `the conversation could not be shortened (${compacted.code})`;
      note(`${why}${isFull ? full : ""}`);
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
 * The conversation without its older pictures, when that alone makes it as much lighter as it has to be. Null: it does not, and the words have
 * to become fewer anyway.
 */
function withoutPictures(given: Asked["messages"], tokens: number, each: number): Fewer | null {
  let [messages, left] = [[...given], 0];
  while (left * each <= tokens) {
    const next = fewerPictures(messages);
    if (next === null) return null;
    [messages, left] = [next.messages, left + next.left];
  }
  return { messages, left };
}

const leftText = (count: number): string =>
  `${count === 1 ? "1 picture has" : `${count} pictures have`} left the conversation, because it was nearly full: the words about ${count === 1 ? "it" : "them"} stay`;

/**
 * The compaction that a person has asked for. The rules write the summary, so the same conversation gives the same one, and no model is
 * paid for it. At most the newer half stays as it is: a short conversation would otherwise stay whole.
 */
async function shortened(
  input: CompactionInput,
  history: number,
  ports: Omit<CompactionPorts, "writer">,
  wish: string,
): Promise<CompactionResult> {
  const keepTokens = Math.min(input.keepTokens, Math.floor(history / 2));
  // What the person asked to keep goes into the summary as their wish; the rules write it, as before.
  const writer: SummaryWriter = (summary, signal) =>
    extractSummary({ ...summary, ...(wish === "" ? {} : { wish }) }, signal);
  try {
    return await compact({ ...input, keepTokens }, { ...ports, writer });
  } catch (error) {
    if (ports.signal?.aborted) throw error;
    // The run did not need it: it goes on with the conversation as it is, and says why.
    const { conversation } = input;
    return { outcome: "rejected", conversation, code: codeOf(error), lost: [], diff: null };
  }
}

/** The messages that earlier runs of the conversation have written down in this project, by the names that they have there. */
export const keptBefore = (history: History | undefined, projectId: string): Set<string> =>
  new Set(history?.kept?.projectId === projectId ? history.kept.handles : []);

type Language = ContractTypes["LanguagePreference"];

/** The language of a message without a word about the language. */
export function languageOf(message: string): Language {
  const text = withoutMark(message);
  const greek = text.match(/\p{Script=Greek}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  // Code and names are Latin in a Greek text too, so a third is enough.
  return languageAfter(text, greek * 2 >= latin && greek > 0 ? "el" : "en");
}

/** The part of the pinned state that a task brings with it, whatever the project looks like. */
export const stateOfTask = (contract: TaskContract): StateOfTask => ({
  active_contract: contract,
  open_acs: contract.acceptance_checks.map(({ check_id }) => check_id),
  language_preference: languageOf(contract.goal),
  active_constraints: [
    contract.mode === "plan"
      ? "Nothing may be changed."
      : `May change: ${contract.editable_scope.join(", ")}`,
  ],
});

async function stateOf({ contract, look }: RunContextOptions): Promise<PinnedState> {
  const state = await look.read();
  return {
    ...stateOfTask(contract),
    project_id: contract.project.project_id,
    repo_root: contract.project.root,
    git_branch: state?.branch ?? null,
    git_head_sha: state?.head ?? null,
    modified_files: [...(state?.changed ?? [])].slice(0, MOST_CHANGED),
    key_decisions: [],
  };
}

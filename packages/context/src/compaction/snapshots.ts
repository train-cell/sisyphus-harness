/**
 * The context of one turn in the kernel (plan A "Time-Travel Session Turn Snapshots"): the prefix and every message behind
 * its handle, the room of each part, the pinned state, and what a compaction changed. A session can be built again from it
 * letter by letter, after a crash or for a fork.
 */
import { createHash } from "node:crypto";
import type { ContractTypes, JsonValue, KernelClient } from "@harness/protocol";
import type { ModelInfo } from "@harness/runtime";
import { Conversation } from "../conversation.ts";
import { ContextError, codeOf } from "../errors.ts";
import type { EvidenceStore } from "../evidence/store.ts";
import type { ContextMessage } from "../messages.ts";
import type { StablePrefix } from "../prefix/prefix.ts";
import type { ContextUsage } from "../slots/reserve.ts";
import type { PinnedState } from "../state.ts";
import { readStateMessage } from "./state-message.ts";

type MessageRef = ContractTypes["MessageRef"];
export type CompactionDiff = ContractTypes["CompactionDiff"];

/**
 * The hooks that ran in a turn, in order. For a turn that is saved again it has to give the same list, else the kernel refuses the
 * second one as other content.
 */
export type HooksOfTurn = (turnIndex: number) => readonly ContractTypes["HookExecution"][];

export interface SnapshotInput {
  readonly conversation: Conversation;
  readonly turnIndex: number;
  readonly tokenizerProfileId: string;
  readonly usage: ContextUsage;
  readonly pinned: PinnedState;
  readonly diff?: CompactionDiff;
}

export interface SnapshotStore {
  /** Saves the context of a turn. The same content again is the same snapshot; other content for the turn is refused. */
  save(input: SnapshotInput): Promise<void>;
  /** The conversation as it was at a turn, or null when that turn has no snapshot. */
  restore(at: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly turnIndex: number;
    readonly model: ModelInfo;
    readonly effort: string | null;
  }): Promise<Conversation | null>;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function roleOf(message: ContextMessage): MessageRef["role"] {
  if (readStateMessage(message) !== null) return "summary";
  if (message.role === "toolResult") return "tool";
  if (message.role === "assistant") return "assistant";
  // Only the mark counts and not the frame of a note: a turn from before the mark can be saved again, and has to be the same then.
  return message.by ?? "user";
}

export class KernelSnapshots implements SnapshotStore {
  readonly #kernel: Pick<KernelClient, "call">;
  readonly #evidence: EvidenceStore;
  readonly #hooks: HooksOfTurn;
  /** Handles of what was kept before, by project and digest. A message is sent to the kernel once. */
  readonly #kept = new Map<string, readonly string[]>();
  readonly #isKept: (handle: string) => boolean;

  /**
   * Without `hooks` every turn is saved as one without hooks. `isKept` knows the handles that the record of the run has in the same project:
   * a message stands there before it is sent to the model, and it is not written a second time.
   */
  constructor(
    kernel: Pick<KernelClient, "call">,
    evidence: EvidenceStore,
    hooks: HooksOfTurn = () => [],
    isKept: (handle: string) => boolean = () => false,
  ) {
    this.#hooks = hooks;
    this.#isKept = isKept;
    this.#kernel = kernel;
    this.#evidence = evidence;
  }

  async save(input: SnapshotInput): Promise<void> {
    const { conversation, pinned } = input;
    const project = pinned.project_id;
    // The prefix has position 0. It is what the program says before anybody else.
    const manifest = await this.#refs(project, 0, "program", conversation.prefix);
    for (const [at, message] of conversation.messages.entries()) {
      manifest.push(...(await this.#refs(project, at + 1, roleOf(message), message)));
    }
    try {
      await this.#kernel.call("ledger.save_turn_snapshot", {
        session_id: conversation.sessionId,
        turn_index: input.turnIndex,
        project_id: project,
        git_branch: pinned.git_branch,
        git_head_sha: pinned.git_head_sha,
        model_id: conversation.setup.model.id,
        tokenizer_profile_id: input.tokenizerProfileId,
        context_budget: input.usage,
        messages_manifest: manifest as unknown as JsonValue,
        hooks_executed: this.#hooks(input.turnIndex) as unknown as JsonValue,
        compaction_diff: input.diff ?? null,
        pinned_state: pinned as unknown as JsonValue,
      });
    } catch (error) {
      if (codeOf(error) !== "ERR_COMMAND_CONFLICT") throw error;
      throw new ContextError(
        "ERR_TURN_TAKEN",
        `turn ${input.turnIndex} has another context already`,
      );
    }
  }

  /**
   * Whether the request of a kept turn began in another way than this conversation does, so that a provider reads all of it again. Null
   * when nobody can say, because that turn was not kept.
   */
  async beganOtherwise(
    { sessionId, prefix }: Conversation,
    turnIndex: number,
  ): Promise<boolean | null> {
    if (turnIndex < 1) return null;
    try {
      const { messages_manifest } = await this.#kernel.call("ledger.get_turn_snapshots", {
        session_id: sessionId,
        turn_index: turnIndex,
      });
      const before = (messages_manifest as unknown as MessageRef[]).find(
        ({ position }) => position === 0,
      );
      return before === undefined ? null : before.content_sha256 !== sha256(JSON.stringify(prefix));
    } catch {
      // intentionally ignored: only the trace asks, and "nobody knows" is an answer there. The run goes on without it.
      return null;
    }
  }

  async restore(at: Parameters<SnapshotStore["restore"]>[0]): Promise<Conversation | null> {
    let refs: MessageRef[];
    try {
      const stored = await this.#kernel.call("ledger.get_turn_snapshots", {
        session_id: at.sessionId,
        turn_index: at.turnIndex,
      });
      refs = stored.messages_manifest as unknown as MessageRef[];
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
    const values: unknown[] = [];
    for (const [, pieces] of Map.groupBy(refs, ({ position }) => position)) {
      const handles = pieces.flatMap(({ handle }) => (handle === undefined ? [] : [handle]));
      const text = await this.#evidence.read(at.projectId, handles);
      if (sha256(text) !== pieces[0]?.content_sha256) {
        throw new ContextError("ERR_SNAPSHOT_DAMAGED", "a kept message is not what was saved");
      }
      values.push(JSON.parse(text));
    }
    const [prefix, ...messages] = values as [StablePrefix, ...ContextMessage[]];
    return new Conversation({
      sessionId: at.sessionId,
      model: at.model,
      effort: at.effort,
      prefix,
      epoch: readStateMessage(messages[0])?.epoch ?? 0,
      messages,
    });
  }

  async #refs(
    projectId: string,
    position: number,
    role: MessageRef["role"],
    value: ContextMessage | StablePrefix,
  ): Promise<MessageRef[]> {
    const text = JSON.stringify(value);
    const content_sha256 = sha256(text);
    const key = `${projectId}\n${content_sha256}`;
    // The handle of a text in one piece is its digest.
    const own = `evidence://${content_sha256}`;
    const known = this.#kept.get(key) ?? (this.#isKept(own) ? [own] : undefined);
    const handles = known ?? (await this.#evidence.keep(projectId, text));
    this.#kept.set(key, handles);
    return handles.map((handle) => ({ position, role, content_sha256, handle }));
  }
}

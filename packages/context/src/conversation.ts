/**
 * One session as the model reads it: the prefix, and after it messages that are only ever added (plan 4 rule 1, 7.3).
 * Nothing that was added can be changed, not even by whoever added it. Only a compaction begins a new epoch
 * (compaction/compact.ts), and it gives a new conversation and leaves this one as it is.
 */
import { canonicalSha256 } from "@harness/protocol";
import { ContextError } from "./errors.ts";
import type { ContextMessage } from "./messages.ts";
import { type ChangePlan, planChange, type Setup } from "./prefix/change.ts";
import type { StablePrefix } from "./prefix/prefix.ts";

export interface ConversationStart extends Setup {
  readonly sessionId: string;
  /** The number of compactions before this one. */
  readonly epoch?: number;
  readonly messages?: readonly ContextMessage[];
}

export class Conversation {
  readonly sessionId: string;
  readonly epoch: number;
  #setup: Setup;
  readonly #messages: ContextMessage[] = [];
  /** A digest over the prefix and all messages so far. Two equal ones mean equal bytes. */
  #digest: string;
  /** The changes whose cost is right for this moment. */
  #plans = new WeakSet<ChangePlan>();

  constructor(start: ConversationStart) {
    this.sessionId = start.sessionId;
    this.epoch = start.epoch ?? 0;
    this.#setup = { model: start.model, effort: start.effort, prefix: start.prefix };
    this.#digest = start.prefix.sha256;
    this.append(...(start.messages ?? []));
  }

  get setup(): Setup {
    return this.#setup;
  }

  get prefix(): StablePrefix {
    return this.#setup.prefix;
  }

  get messages(): readonly ContextMessage[] {
    return [...this.#messages];
  }

  get digest(): string {
    return this.#digest;
  }

  append(...messages: readonly ContextMessage[]): void {
    for (const given of messages) {
      if (given.role === "system") {
        throw new ContextError("ERR_CONTEXT_SYSTEM", "the prefix is the only system message");
      }
      const message = frozen(structuredClone(given));
      this.#messages.push(message);
      this.#digest = canonicalSha256([this.#digest, JSON.stringify(message)]);
      this.#plans = new WeakSet();
    }
  }

  /** The same prefix and the same past, and from here on two ways. The cache of the parent serves both. */
  fork(sessionId: string): Conversation {
    return new Conversation({
      ...this.#setup,
      sessionId,
      epoch: this.epoch,
      messages: this.#messages,
    });
  }

  /** What a change would cost now. `sentTokens` is an upper bound of what the provider has read so far. */
  propose(next: Partial<Setup>, sentTokens: number): ChangePlan {
    const plan = planChange(this.#setup, next, this.#messages.length === 0 ? 0 : sentTokens);
    this.#plans.add(plan);
    return plan;
  }

  /** Makes a change that was proposed for this moment. The user has seen what it costs. */
  apply(plan: ChangePlan): void {
    if (!this.#plans.has(plan)) {
      throw new ContextError(
        "ERR_CHANGE_NOT_SHOWN",
        "the cost of this change was not worked out here",
      );
    }
    this.#plans = new WeakSet();
    this.#setup = plan.next;
    this.#digest = canonicalSha256([this.#digest, plan.next.prefix.sha256]);
  }
}

function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) frozen(item);
    Object.freeze(value);
  }
  return value;
}

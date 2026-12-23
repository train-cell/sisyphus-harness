/**
 * The record of a run over the kernel. It has two connections: the worker's own, with the run token, for everything that
 * the lease protects, and the system's, for the session, for kept content and for what a person would look at.
 *
 * The follow of the worker's own run does two jobs. It is the sign of life that the kernel watches, and it says when
 * somebody cancelled the run or gave it to another worker.
 */
import { join } from "node:path";
import {
  type CallOptions,
  type EffectOutcome,
  type EffectRecord,
  KernelClient,
  Token,
} from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import {
  digestIn,
  type EffectRef,
  type Entry,
  handleOf,
  type Interruption,
  type NewEvent,
  type OpenedRun,
  PIECE_BYTES,
  piecesOf,
  type ResultReceipt,
  type Run,
  type RunAccount,
  type RunEvent,
  type RunStore,
  type WrittenEvent,
} from "./run-store.ts";

/** What `run.submit`, `run.resume` and `run.take_over` give to a worker. */
export interface RunGrant {
  readonly run: Run;
  readonly run_token: string;
}

export interface KernelRunOptions {
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly deadlineMs?: number;
}

const OPEN: readonly EffectRecord["state"][] = ["prepared", "dispatched", "unknown"];
/** The search text of an entry. The whole message is kept beside it. */
const MAX_ENTRY_CHARS = 200_000;
const EVENT_PAGE = 500;

export class KernelRunStore implements RunStore {
  readonly runId: string;
  readonly #run: Run;
  readonly #worker: KernelClient;
  readonly #system: KernelClient;
  readonly #patience: CallOptions;
  readonly #interruption = new AbortController();
  readonly #closing = new AbortController();
  #following: Promise<void> = Promise.resolve();
  #lastEntry: string | null = null;

  private constructor(options: KernelRunOptions, worker: KernelClient, system: KernelClient) {
    this.runId = options.grant.run.run_id;
    this.#run = options.grant.run;
    this.#worker = worker;
    this.#system = system;
    this.#patience = { deadlineMs: options.deadlineMs ?? 30_000 };
  }

  static async connect(options: KernelRunOptions): Promise<KernelRunStore> {
    const system = await KernelClient.connect({ appHome: options.appHome, as: "system" });
    try {
      const worker = await KernelClient.connectWith({
        socketPath: join(options.appHome, "run", "kernel.sock"),
        token: new Token(options.grant.run_token),
      });
      const store = new KernelRunStore(options, worker, system);
      store.#following = store.#follow(options.grant.run.last_seq);
      return store;
    } catch (error) {
      system.close();
      throw error;
    }
  }

  get interrupted(): AbortSignal {
    return this.#interruption.signal;
  }

  async open(): Promise<OpenedRun> {
    const run = await this.#worker.call("run.get", { run_id: this.runId }, this.#patience);
    const events: RunEvent[] = [];
    let after = 0;
    for (;;) {
      const page = await this.#worker.call(
        "run.events",
        {
          run_id: this.runId,
          after_seq: after,
          limit: EVENT_PAGE,
        },
        this.#patience,
      );
      if (page.reset !== undefined) {
        throw new RuntimeError("ERR_RECORD_GONE", "the first events of this run are gone");
      }
      events.push(...page.events.filter((event) => event.event_type !== "token_delta"));
      after = page.last_seq;
      if (page.events.length === 0 || after >= page.head_seq) break;
    }
    for (const event of events) {
      const entry = (event.payload as { readonly entry_id?: unknown }).entry_id;
      if (typeof entry === "string") this.#lastEntry = entry;
    }
    return { run, events, openEffects: (await this.account()).openEffects };
  }

  async append(event: NewEvent): Promise<WrittenEvent> {
    const written = await this.#worker.call(
      "run.append_event",
      {
        run_id: this.runId,
        event_type: event.type,
        payload: event.payload as never,
        ...(event.nextState === undefined ? {} : { next_state: event.nextState }),
        ...(event.reason === undefined ? {} : { state_reason: event.reason }),
        ...(event.effects === undefined ? {} : { effects: [...event.effects] }),
      },
      this.#patience,
    );
    return { seq: written.run_seq, effectIds: written.effect_ids };
  }

  async text(text: string): Promise<void> {
    await this.#system.call(
      "ledger.append_stream_event",
      {
        run_id: this.runId,
        lease_epoch: this.#run.lease_epoch,
        text,
      },
      this.#patience,
    );
  }

  async dispatch(effectId: string): Promise<void> {
    await this.#worker.call(
      "run.dispatch_effect",
      {
        run_id: this.runId,
        effect_id: effectId,
      },
      this.#patience,
    );
  }

  async settle(effectId: string, outcome: EffectOutcome): Promise<void> {
    await this.#worker.call(
      "run.settle_effect",
      {
        run_id: this.runId,
        effect_id: effectId,
        outcome,
      },
      this.#patience,
    );
  }

  async reconcile(effectId: string): Promise<void> {
    await this.#system.call(
      "run.reconcile",
      { run_id: this.runId, effect_id: effectId },
      this.#patience,
    );
  }

  async account(): Promise<RunAccount> {
    const { effects } = await this.#system.call(
      "run.review",
      { run_id: this.runId },
      this.#patience,
    );
    const used = effects.flatMap((effect) => effect.approval_id ?? []);
    return {
      openEffects: effects.filter((effect) => OPEN.includes(effect.state)).map(refOf),
      approvals: [...new Set(used)],
    };
  }

  async keep(content: string): Promise<readonly string[]> {
    const handles: string[] = [];
    for (const piece of piecesOf(content)) {
      const stored = await this.#system.call(
        "store.put_blob",
        {
          project_id: this.#projectId(),
          retention_class: "session",
          data_hex: piece.toString("hex"),
        },
        this.#patience,
      );
      handles.push(handleOf(stored.sha256));
    }
    return handles;
  }

  async read(handles: readonly string[]): Promise<string> {
    const pieces: Buffer[] = [];
    for (const handle of handles) {
      const blob = await this.#system.call(
        "store.get_blob",
        {
          sha256: digestIn(handle),
          project_id: this.#projectId(),
          offset: 0,
          length: PIECE_BYTES,
        },
        this.#patience,
      );
      if (blob.length !== blob.total) {
        throw new RuntimeError("ERR_CONTENT_CUT", "kept content is longer than one piece");
      }
      pieces.push(Buffer.from(blob.data_hex, "hex"));
    }
    return Buffer.concat(pieces).toString("utf8");
  }

  async entry(entry: Entry): Promise<string> {
    const letters = [...entry.text];
    const stored = await this.#system.call(
      "ledger.append_entry",
      {
        session_id: this.#run.session_id,
        parent_entry_id: this.#lastEntry,
        turn_index: entry.turn,
        role: entry.role,
        body:
          letters.length > MAX_ENTRY_CHARS
            ? letters.slice(0, MAX_ENTRY_CHARS).join("")
            : entry.text,
        project_id: this.#projectId(),
      },
      this.#patience,
    );
    this.#lastEntry = stored.entry_id;
    return stored.entry_id;
  }

  async receipt(): Promise<ResultReceipt | null> {
    const { receipt } = await this.#system.call(
      "run.receipt",
      { run_id: this.runId },
      this.#patience,
    );
    return receipt;
  }

  async finish(receipt: ResultReceipt): Promise<ResultReceipt> {
    try {
      const { run } = await this.#worker.call(
        "run.finish",
        { run_id: this.runId, receipt },
        this.#patience,
      );
      return run.receipt ?? receipt;
    } catch (error) {
      // Somebody ended the run first. Its receipt was written once, and it is the one that counts.
      const stands = await this.receipt();
      if (stands === null) throw error;
      return stands;
    }
  }

  async close(): Promise<void> {
    this.#closing.abort();
    this.#worker.close();
    this.#system.close();
    await this.#following;
  }

  async #follow(fromSeq: number): Promise<void> {
    let end: Interruption = { kind: "ended" };
    try {
      const events = this.#worker.follow(this.runId, fromSeq, { signal: this.#closing.signal });
      // Every event is this worker's own, except the one that ends the run.
      for await (const _event of events) if (this.#closing.signal.aborted) return;
    } catch (error) {
      end = { kind: "lost", error: error instanceof Error ? error : new Error(String(error)) };
    }
    if (!this.#closing.signal.aborted) this.#interruption.abort(end);
  }

  /** The project whose content this is. A run without one belongs to the home project of the kernel. */
  #projectId(): string {
    return this.#run.contract.project.project_id;
  }
}

/** The form of an effect in a receipt, which the kernel compares with its own. */
function refOf(effect: EffectRecord): EffectRef {
  return {
    effect_id: effect.effect_id,
    run_id: effect.run_id,
    ...(effect.approval_id === null ? {} : { approval_id: effect.approval_id }),
    kind: effect.kind,
    target: effect.target,
    state: effect.state,
    ...(effect.before_sha256 === null ? {} : { expected_before_sha256: effect.before_sha256 }),
    ...(effect.after_sha256 === null ? {} : { expected_after_sha256: effect.after_sha256 }),
  };
}

/**
 * The record of a run over the kernel. It has two connections: the worker's own, with the run token, for everything that
 * the lease protects, and the system's, for the session, for kept content and for what a person would look at.
 *
 * The follow of the worker's own run does two jobs. It is the sign of life that the kernel watches, and it says when
 * somebody cancelled the run or gave it to another worker.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  type CallOptions,
  type EffectOutcome,
  type EffectRecord,
  KernelClient,
  type MessageEntry,
  type MethodResults,
  Token,
  type UsedInRun,
} from "@harness/protocol";
import { codeOf, RuntimeError } from "../errors.ts";
import { isOfFiles } from "../interaction/file-log.ts";
import { canRewind, type RunRecord } from "../interaction/rewind.ts";
import {
  type AttemptEnd,
  type AttemptWish,
  digestIn,
  type EffectRef,
  type Entry,
  type Follows,
  followsIn,
  handleOf,
  type Interruption,
  type LimitUse,
  type NewEvent,
  type OpenedRun,
  PIECE_BYTES,
  piecesOf,
  type ResultReceipt,
  type Run,
  type RunAccount,
  type RunEvent,
  type RunStore,
  type TextsWithKeys,
  type TextsWithoutKeys,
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
  /** How often the run asks the kernel for a new token of itself. 0 turns the renewal off. */
  readonly renewEveryMs?: number;
}

const OPEN: readonly EffectRecord["state"][] = ["prepared", "dispatched", "unknown"];
/** The search text of an entry. The whole message is kept beside it. */
const MAX_ENTRY_CHARS = 200_000;
/**
 * The longest message that goes in one line with its event. A letter may need six bytes on the wire, and the line, with
 * the entry beside the message, has room for 4 MiB.
 */
const MAX_JOINED_BYTES = PIECE_BYTES / 4;
const EVENT_PAGE = 500;
/** So many runs of a conversation a rewind reads. */
const MOST_RUNS = 500;
/**
 * A worker token lasts a day at most (the kernel gives it until the deadline of the run, or a day from its last change). The worker
 * asks for a new one every hour, so that it never presents an old one that has ended (plan §7.6, M1.8).
 */
const RENEW_EVERY_MS = 60 * 60 * 1000;
/**
 * A worker that cannot reach the kernel tries again for this long, and then stops. It is shorter than the 5 seconds after
 * which the kernel gives the run away (`workers::GRACE`), so its tools are told to stop before the next worker begins.
 */
const STOP_AFTER_MS = 3_000;
const TRY_AGAIN_MS = 100;
const CONNECTION_LOST: ReadonlySet<string> = new Set([
  "ERR_CONNECTION_LOST",
  "ERR_KERNEL_NOT_RUNNING",
  "ERR_CONNECT",
  "ERR_DEADLINE",
]);

/** The content that was kept under these handles, in order. Any run of the project can read it through a system connection. */
export async function keptBytes(
  system: Pick<KernelClient, "call">,
  project_id: string,
  handles: readonly string[],
  patience: CallOptions = {},
): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for (const handle of handles) {
    const blob = await system.call(
      "store.get_blob",
      { sha256: digestIn(handle), project_id, offset: 0, length: PIECE_BYTES },
      patience,
    );
    if (blob.length !== blob.total) {
      throw new RuntimeError("ERR_CONTENT_CUT", "kept content is longer than one piece");
    }
    pieces.push(Buffer.from(blob.data_hex, "hex"));
  }
  return Buffer.concat(pieces);
}

/** The kernel takes content that no event names away after two weeks. Long before that it is asked again. */
const KEPT_MS = 60 * 60 * 1000;
const MOST_KEPT = 20_000;

export class KernelRunStore implements RunStore {
  readonly runId: string;
  readonly #run: Run;
  readonly #worker: KernelClient;
  readonly #system: KernelClient;
  readonly #patience: CallOptions;
  readonly #interruption = new AbortController();
  readonly #lost = new AbortController();
  readonly #closing = new AbortController();
  #following: Promise<void> = Promise.resolve();
  #renewal: ReturnType<typeof setInterval> | undefined = undefined;
  #lastEntry: string | null = null;
  #used: (() => UsedInRun) | null = null;
  /** The turn of the entry that this run goes on from. */
  #firstTurn = 0;
  /** The digests of what the kernel has written to the disk for this run, and when. */
  readonly #kept = new Map<string, number>();
  /** What the record of this run says of files, also what earlier workers have written. */
  #ofFiles: Pick<RunEvent, "payload">[] = [];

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
      store.#renewals(options.renewEveryMs ?? RENEW_EVERY_MS);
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
    const events = await this.#eventsOf(this.runId, this.#worker);
    for (const event of events) {
      this.#goOnFrom(followsIn(event));
      const entry = (event.payload as { readonly entry_id?: unknown }).entry_id;
      if (typeof entry === "string") this.#lastEntry = entry;
    }
    this.#ofFiles = events.filter(({ payload }) => isOfFiles(payload));
    return { run, events, openEffects: (await this.account()).openEffects };
  }

  /** The whole record of a run without the frames of text. */
  async #eventsOf(run_id: string, client: KernelClient): Promise<RunEvent[]> {
    const events: RunEvent[] = [];
    for (let after_seq = 0; ; ) {
      const page = await client.call(
        "run.events",
        { run_id, after_seq, limit: EVENT_PAGE },
        this.#patience,
      );
      if (page.reset !== undefined) {
        throw new RuntimeError("ERR_RECORD_GONE", "the first events of this run are gone");
      }
      events.push(...page.events.filter((event) => event.event_type !== "token_delta"));
      after_seq = page.last_seq;
      if (page.events.length === 0 || after_seq >= page.head_seq) return events;
    }
  }

  async append(event: NewEvent): Promise<WrittenEvent> {
    const { message } = event;
    const { content } = message ?? {};
    // A longer message is kept before the event, which then names it itself.
    const long = content !== undefined && Buffer.byteLength(content) > MAX_JOINED_BYTES;
    const pieces = long ? { message: await this.keep(content) } : {};
    const written = await this.#held((options) =>
      this.#worker.call(
        "run.append_event",
        {
          run_id: this.runId,
          event_type: event.type,
          payload: {
            ...event.payload,
            ...pieces,
            ...(event.follows === undefined ? {} : { follows: event.follows }),
          } as never,
          ...(event.nextState === undefined ? {} : { next_state: event.nextState }),
          ...(event.reason === undefined ? {} : { state_reason: event.reason }),
          ...(event.effects === undefined ? {} : { effects: [...event.effects] }),
          ...(message === undefined
            ? {}
            : {
                message: {
                  ...(long || content === undefined ? {} : { content }),
                  ...(message.entry === undefined ? {} : { entry: this.#entry(message.entry) }),
                  ...(message.delivers === undefined ? {} : { delivers: message.delivers }),
                },
              }),
        },
        options,
      ),
    );
    if (isOfFiles(event.payload)) this.#ofFiles.push({ payload: event.payload as never });
    this.#goOnFrom(event.follows ?? null);
    this.#lastEntry = written.entry_id ?? this.#lastEntry;
    return {
      seq: written.run_seq,
      effectIds: written.effect_ids,
      names: {
        ...pieces,
        ...(written.message === undefined ? {} : { message: [written.message] }),
        ...(written.entry_id === undefined ? {} : { entry_id: written.entry_id }),
        ...(message?.delivers === undefined ? {} : { delivers: message.delivers }),
      },
    };
  }

  #goOnFrom(follows: Follows | null): void {
    if (follows === null) return;
    this.#lastEntry = follows.entry;
    this.#firstTurn = follows.turn;
  }

  /** An entry follows the one before it in the session. */
  #entry(entry: Entry): MessageEntry {
    const letters = [...entry.text];
    const cut = letters.length > MAX_ENTRY_CHARS;
    return {
      parent_entry_id: this.#lastEntry,
      turn_index: this.#firstTurn + entry.turn,
      role: entry.role,
      body: cut ? letters.slice(0, MAX_ENTRY_CHARS).join("") : entry.text,
    };
  }

  async text(text: string): Promise<void> {
    await this.#held((options) =>
      this.#system.call(
        "ledger.append_stream_event",
        {
          run_id: this.runId,
          lease_epoch: this.#run.lease_epoch,
          text,
        },
        options,
      ),
    );
  }

  async withoutKeys(asked: TextsWithKeys): Promise<TextsWithoutKeys> {
    return this.#system.call("trust.redact_many", asked, this.#patience);
  }

  async dispatch(effectId: string): Promise<void> {
    await this.#held((options) =>
      this.#worker.call(
        "run.dispatch_effect",
        {
          run_id: this.runId,
          effect_id: effectId,
        },
        options,
      ),
    );
  }

  async settle(effectId: string, outcome: EffectOutcome): Promise<void> {
    await this.#held((options) =>
      this.#worker.call(
        "run.settle_effect",
        {
          run_id: this.runId,
          effect_id: effectId,
          outcome,
        },
        options,
      ),
    );
  }

  async reconcile(effectId: string): Promise<void> {
    await this.#system.call(
      "run.reconcile",
      { run_id: this.runId, effect_id: effectId },
      this.#patience,
    );
  }

  async reserve(wish: AttemptWish): Promise<string> {
    const { entry_id } = await this.#held((options) =>
      this.#system.call(
        "guards.reserve",
        {
          run_id: this.runId,
          lease_epoch: this.#run.lease_epoch,
          attempt: wish.attempt,
          ...(wish.turn === undefined ? {} : { turn: wish.turn }),
          provider_id: wish.providerId,
          model_id: wish.modelId,
          tokens_high: wish.tokensHigh,
          cost_usd_high: wish.costUsdHigh,
        },
        options,
      ),
    );
    return entry_id;
  }

  async settleCharge(chargeId: string, end: AttemptEnd): Promise<void> {
    const known =
      end.outcome === "used"
        ? { tokens: end.tokens, cost_usd: end.costUsd, input_tokens: end.inputTokens }
        : {};
    const { tokens: at_most_tokens, costUsd: at_most_cost_usd } =
      end.outcome === "not_made" ? { tokens: null, costUsd: null } : end.atMost;
    await this.#held((options) =>
      this.#system.call(
        "guards.settle",
        {
          run_id: this.runId,
          lease_epoch: this.#run.lease_epoch,
          entry_id: chargeId,
          outcome: end.outcome,
          ...withoutNull({ ...known, at_most_tokens, at_most_cost_usd }),
        },
        options,
      ),
    );
  }

  async limitsUsed(providerId: string): Promise<readonly LimitUse[]> {
    const { run_id, lease_epoch, contract } = this.#run;
    const now = await this.#held((options) =>
      this.#system.call(
        "guards.check_budget",
        // A request that asks for nothing. Its number belongs to no attempt, because none is made.
        {
          ...{ run_id, lease_epoch, attempt: Number.MAX_SAFE_INTEGER, provider_id: providerId },
          ...{ tokens_high: 0, cost_usd_high: 0 },
        },
        options,
      ),
    );
    const limitAt = (path: string): number | null => {
      const value = now.limits.find((one) => one.path === path)?.value;
      return typeof value === "number" ? value : null;
    };
    const ofProvider = `/providers/${providerId.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    // A provider that the file names has limits of its own, and those for every other one do not hold for it.
    const isNamed = now.limits.some(({ path }) => path.startsWith(`${ofProvider}/`));
    const { max_tokens = null, max_cost_usd = null } = contract.caps;
    const all = [
      { limit: "run", totals: now.run, tokens: max_tokens, money: max_cost_usd },
      ...(
        [
          ["provider", isNamed ? ofProvider : "/provider_day", now.provider_day],
          ["day", "/day", now.day],
          ["month", "/month", now.month],
        ] as const
      ).map(([limit, place, totals]) => ({
        ...{ limit, totals },
        tokens: limitAt(`${place}/max_tokens`),
        money: limitAt(`${place}/max_cost_usd`),
      })),
    ] as const;
    return all.flatMap(({ limit, totals, tokens, money }) => [
      ...(tokens === null
        ? []
        : [{ limit, what: "tokens", spent: tokensOf(totals), most: tokens }]),
      ...(money === null
        ? []
        : [{ limit, what: "money", spent: totals.cost_known_usd, most: money }]),
    ]) as readonly LimitUse[];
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

  async canRewind(): Promise<boolean> {
    const own = { runId: this.runId, events: this.#ofFiles };
    try {
      return await canRewind(this.#run.contract.project.root, [own, ...(await this.#since())]);
    } catch {
      // intentionally ignored: of a folder or a record that nobody can read nothing comes back
      return false;
    }
  }

  /** The agents that have worked for this run in its conversation and its folder, the oldest first. A rewind of this run takes them along. */
  async #since(): Promise<RunRecord[]> {
    const { session_id, project } = this.#run.contract;
    const { runs } = await this.#system.call(
      "run.list",
      { session_id, limit: MOST_RUNS },
      this.#patience,
    );
    const at = runs.findIndex(({ run_id }) => run_id === this.runId);
    const found: RunRecord[] = [];
    for (const { run_id } of runs.slice(0, Math.max(0, at)).reverse()) {
      const { contract } = await this.#system.call("run.get", { run_id }, this.#patience);
      if (contract.project.root !== project.root) continue;
      const events = await this.#eventsOf(run_id, this.#system);
      found.push({ runId: run_id, events: events.filter(({ payload }) => isOfFiles(payload)) });
    }
    return found;
  }

  /**
   * The same content goes to the kernel once in a while: a command that changes many files writes the same into some of them, and each write
   * waits for the disk. It counts only when the kernel has answered, so a kill loses nothing by it.
   */
  async keep(content: string | Uint8Array): Promise<readonly string[]> {
    const handles: string[] = [];
    for (const piece of piecesOf(content)) {
      const digest = createHash("sha256").update(piece).digest("hex");
      if (Date.now() - (this.#kept.get(digest) ?? 0) < KEPT_MS) {
        handles.push(handleOf(digest));
        continue;
      }
      const stored = await this.#system.call(
        "store.put_blob",
        {
          project_id: this.#projectId(),
          retention_class: "session",
          data_hex: piece.toString("hex"),
        },
        this.#patience,
      );
      if (this.#kept.size >= MOST_KEPT) this.#kept.clear();
      this.#kept.set(stored.sha256, Date.now());
      handles.push(handleOf(stored.sha256));
    }
    return handles;
  }

  async read(handles: readonly string[]): Promise<string> {
    return (await this.bytes(handles)).toString("utf8");
  }

  async bytes(handles: readonly string[]): Promise<Buffer> {
    return keptBytes(this.#system, this.#projectId(), handles, this.#patience);
  }

  async receipt(): Promise<ResultReceipt | null> {
    const { receipt } = await this.#system.call(
      "run.receipt",
      { run_id: this.runId },
      this.#patience,
    );
    return receipt;
  }

  /** Whoever puts the run together knows what it uses. It is asked once, when the run ends, and stands in the record with the receipt. */
  tellsUse(used: () => UsedInRun): void {
    this.#used = used;
  }

  async finish(receipt: ResultReceipt): Promise<ResultReceipt> {
    const used = this.#used?.();
    const end = { run_id: this.runId, receipt, ...(used === undefined ? {} : { used }) };
    try {
      const { run } = await this.#held((options) => this.#worker.call("run.finish", end, options));
      return run.receipt ?? receipt;
    } catch (error) {
      if (this.#lost.signal.aborted || codeOf(error) === "ERR_STALE_LEASE") throw error;
      // Somebody ended the run first. Its receipt was written once, and it is the one that counts.
      const stands = await this.receipt();
      if (stands === null) throw error;
      return stands;
    }
  }

  /** Asks for a new token of the run every `every` milliseconds, and presents it on the worker connection from then on. */
  #renewals(every: number): void {
    if (every <= 0) return;
    this.#renewal = setInterval(() => {
      // intentionally ignored: a renewal that fails is no end of the run; the calls of the run say so themselves, as they do without it.
      this.#renew().catch(() => undefined);
    }, every);
    this.#renewal.unref();
  }

  async #renew(): Promise<void> {
    const { run_token } = await this.#worker.call(
      "run.renew_token",
      { run_id: this.runId, lease_epoch: this.#run.lease_epoch },
      this.#patience,
    );
    this.#worker.renewToken(new Token(run_token));
  }

  async close(): Promise<void> {
    this.#closing.abort();
    if (this.#renewal !== undefined) clearInterval(this.#renewal);
    this.#worker.close();
    this.#system.close();
    await this.#following;
  }

  /**
   * Listens to the run until it ends. When the connection is lost, the worker has to show the kernel in time that it
   * lives, or it stops itself, because the kernel may then give the run to another one.
   */
  async #follow(fromSeq: number): Promise<void> {
    const signal = this.#closing.signal;
    let last = fromSeq;
    while (!signal.aborted) {
      try {
        // Only the end of the run counts here, so what a slow reader has missed is not read again.
        const onReset = ({ cursor }: { readonly cursor: number }): void => {
          last = cursor;
        };
        const options = { signal, reconnectAttempts: 0, onReset };
        for await (const event of this.#worker.follow(this.runId, last, options)) {
          last = event.run_seq;
        }
        if (!signal.aborted) this.#interrupt({ kind: "ended" });
        return;
      } catch (error) {
        try {
          if (!CONNECTION_LOST.has(codeOf(error))) throw error;
          last = await this.#reachAgain(signal);
        } catch (lost) {
          if (signal.aborted) return;
          const why = lost instanceof Error ? lost : new Error(String(lost));
          this.#interrupt({ kind: "lost", error: why });
          return;
        }
      }
    }
  }

  /** Connects again, which is the sign of life, and gives the number of the last event. */
  async #reachAgain(signal: AbortSignal): Promise<number> {
    const until = Date.now() + STOP_AFTER_MS;
    for (;;) {
      try {
        const deadlineMs = Math.max(1, until - Date.now());
        const run = await this.#worker.call(
          "run.get",
          { run_id: this.runId },
          { deadlineMs, signal },
        );
        return run.last_seq;
      } catch (error) {
        const again = CONNECTION_LOST.has(codeOf(error)) && Date.now() + TRY_AGAIN_MS < until;
        if (!again) throw error;
        await setTimeout(TRY_AGAIN_MS, undefined, { signal });
      }
    }
  }

  /**
   * A write of the worker. When it has lost the run it writes nothing more, also when it finds its way back to the kernel
   * later, and a write that still waits for the kernel ends with the reason.
   */
  async #held<T>(write: (options: CallOptions) => Promise<T>): Promise<T> {
    const { signal } = this.#lost;
    try {
      signal.throwIfAborted();
      return await write({ ...this.#patience, signal });
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    }
  }

  #interrupt(why: Interruption): void {
    if (why.kind === "lost") this.#lost.abort(why.error);
    this.#interruption.abort(why);
  }

  /** The project whose content this is. A run without one belongs to the home project of the kernel. */
  #projectId(): string {
    return this.#run.contract.project.project_id;
  }
}

/** What is not known is left out. */
const withoutNull = (given: { readonly [name: string]: number | null }) =>
  Object.fromEntries(
    Object.entries(given).filter((entry): entry is [string, number] => entry[1] !== null),
  );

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

/** All tokens that count against a limit, as the kernel adds them up. */
const tokensOf = (totals: MethodResults["guards.check_budget"]["day"]): number =>
  totals.reserved_tokens + totals.settled_tokens + totals.uncertain_tokens;

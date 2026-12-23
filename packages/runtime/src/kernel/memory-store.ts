/**
 * The record of a run in memory. It keeps the rules of the kernel that a worker can break (states, order of an effect,
 * what a receipt must list), so that a test without a kernel finds the same mistakes.
 */
import { createHash } from "node:crypto";
import { decode, type EffectOutcome } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import type { Inbox, WaitingMessage } from "../loop/ports.ts";
import { withWholeLetters } from "../text.ts";
import {
  type AttemptEnd,
  type AttemptWish,
  digestIn,
  type EffectRef,
  type Entry,
  handleOf,
  type Interruption,
  type KeptMessage,
  type MessageNames,
  type NewEvent,
  type OpenedRun,
  piecesOf,
  type ResultReceipt,
  type Run,
  type RunAccount,
  type RunEvent,
  type RunState,
  type RunStore,
  type WrittenEvent,
} from "./run-store.ts";

const ENDED: readonly RunState[] = ["succeeded", "failed", "cancelled", "budget_exhausted"];
const ENDS: readonly RunState[] = ["failed", "cancelled", "budget_exhausted"];
/** The moves that a worker may ask for, as in `transitions.rs`. */
const MOVES: Partial<Record<RunState, readonly RunState[]>> = {
  accepted: ["queued", "running", "failed", "cancelled"],
  queued: ["running", "paused", ...ENDS],
  running: ["verifying", "waiting_input", "waiting_approval", "paused", ...ENDS],
  verifying: ["succeeded", "running", "waiting_input", "waiting_approval", ...ENDS],
  reconciling: ["queued", "running", "verifying", ...ENDS],
};
const NEXT_EFFECT: Partial<Record<EffectRef["state"], readonly EffectRef["state"][]>> = {
  prepared: ["dispatched", "unknown"],
  dispatched: ["confirmed", "unknown"],
  unknown: ["reconciled"],
};

export interface StoredEntry extends Entry {
  readonly id: string;
}

/** An attempt and what it counts: its estimate, until somebody says what it used. */
export interface Charge {
  readonly wish: AttemptWish;
  readonly state: "reserved" | "settled" | "uncertain" | "refunded";
  readonly tokens: number;
  readonly costUsd: number | null;
}

/** What stays when a worker is lost. */
interface MemoryRecord {
  run: Run;
  readonly events: RunEvent[];
  readonly effects: Map<string, EffectRef>;
  readonly entries: StoredEntry[];
  readonly blobs: Map<string, Buffer>;
  readonly waiting: Map<string, WaitingMessage & { taken: boolean }>;
  readonly charges: Map<string, Charge>;
}

export class MemoryRunStore implements RunStore {
  readonly runId: string;
  readonly #record: MemoryRecord;
  readonly #epoch: number;
  readonly #now: () => number;
  readonly #interruption = new AbortController();

  constructor(contract: Run["contract"], now: () => number = Date.now, takenFrom?: MemoryRunStore) {
    this.runId = contract.run_id;
    this.#now = now;
    this.#record = takenFrom === undefined ? newRecord(contract, now()) : takenFrom.#record;
    this.#epoch = this.#run.lease_epoch;
  }

  /** What `run.take_over` does: the record goes to a new worker, and this one may write nothing more. */
  takeOver(): MemoryRunStore {
    if (this.#ended()) throw new RuntimeError("ERR_INVALID_TRANSITION", "the run has ended");
    for (const [id, effect] of this.effects) {
      if (effect.state === "prepared" || effect.state === "dispatched") {
        this.effects.set(id, { ...effect, state: "unknown" });
      }
    }
    this.#leaveCharges();
    if (this.#open().length > 0) this.#move("reconciling", "worker_lost");
    this.#run = { ...this.#run, lease_epoch: this.#epoch + 1, state_reason: "worker_lost" };
    this.#write("status", { state: this.#run.state, state_reason: "worker_lost" });
    return new MemoryRunStore(this.#run.contract, this.#now, this);
  }

  get events(): RunEvent[] {
    return this.#record.events;
  }

  get effects(): Map<string, EffectRef> {
    return this.#record.effects;
  }

  get charges(): Map<string, Charge> {
    return this.#record.charges;
  }

  get entries(): StoredEntry[] {
    return this.#record.entries;
  }

  get #run(): Run {
    return this.#record.run;
  }

  set #run(run: Run) {
    this.#record.run = run;
  }

  get interrupted(): AbortSignal {
    return this.#interruption.signal;
  }

  get run(): Run {
    return this.#run;
  }

  async open(): Promise<OpenedRun> {
    return {
      run: this.#run,
      events: this.events.filter((event) => event.event_type !== "token_delta"),
      openEffects: this.#open(),
    };
  }

  async append(event: NewEvent): Promise<WrittenEvent> {
    this.#mustBeOpen();
    if (JSON.stringify(withWholeLetters(event)) !== JSON.stringify(event)) {
      throw new RuntimeError("ERR_JSON_UNICODE", "a lone surrogate is not text");
    }
    if (event.effects !== undefined && event.effects.length > 0) this.#mayAct();
    if (event.nextState !== undefined) this.#move(event.nextState, event.reason);
    if (event.message?.delivers !== undefined) this.#deliver(event.message.delivers);
    const names = event.message === undefined ? {} : this.#keepMessage(event.message);
    const seq = this.#write(event.type, {
      ...event.payload,
      ...names,
      ...(event.follows === undefined ? {} : { follows: event.follows }),
      ...(event.nextState === undefined ? {} : { state: event.nextState }),
      ...(event.reason === undefined ? {} : { state_reason: event.reason }),
    });
    const effectIds = (event.effects ?? []).map((intent) => {
      const effect_id = `effect-${this.effects.size + 1}`;
      this.effects.set(effect_id, {
        effect_id,
        run_id: this.runId,
        kind: intent.kind,
        target: intent.target,
        state: "prepared",
        ...(intent.before_sha256 == null ? {} : { expected_before_sha256: intent.before_sha256 }),
        ...(intent.after_sha256 == null ? {} : { expected_after_sha256: intent.after_sha256 }),
      });
      return effect_id;
    });
    return { seq, effectIds, names };
  }

  #keepMessage({ content, entry, delivers }: KeptMessage): MessageNames {
    const names = { message: this.#keep(content), ...(delivers === undefined ? {} : { delivers }) };
    if (entry === undefined) return names;
    const id = `entry-${this.entries.length + 1}`;
    this.entries.push({ ...entry, id });
    return { ...names, entry_id: id };
  }

  /** Puts a message in line for this run, as somebody outside does. */
  put(text: string, holds = true): string {
    const id = `waiting-${this.#record.waiting.size + 1}`;
    this.#record.waiting.set(id, { id, text, holds, taken: false });
    return id;
  }

  /** Whoever wrote it takes it back. */
  withdraw(id: string): void {
    this.#deliver(id);
  }

  /** What waits for this run, oldest first. */
  readonly inbox: Inbox = async () =>
    [...this.#record.waiting.values()].filter(({ taken }) => !taken);

  #deliver(id: string): void {
    const message = this.#record.waiting.get(id);
    if (message === undefined || message.taken) {
      throw new RuntimeError("ERR_NOT_FOUND", `no message waits with the ID ${id}`);
    }
    message.taken = true;
  }

  async text(text: string): Promise<void> {
    this.#mustBeOpen();
    this.#write("token_delta", { text });
  }

  async dispatch(effectId: string): Promise<void> {
    this.#mustBeOpen();
    this.#mayAct();
    this.#change(effectId, "dispatched");
  }

  async settle(effectId: string, outcome: EffectOutcome): Promise<void> {
    this.#mustHold();
    this.#change(effectId, outcome);
    if (outcome === "unknown" && !this.#ended() && this.#run.state !== "reconciling") {
      this.#move("reconciling", "effect_unknown");
      this.#write("status", { state: "reconciling", state_reason: "effect_unknown" });
    }
  }

  async reconcile(effectId: string): Promise<void> {
    this.#change(effectId, "reconciled");
  }

  /** The limits of the contract, as the ledger counts them. The limits of the owner are the kernel's alone. */
  async reserve(wish: AttemptWish): Promise<string> {
    this.#mustBeOpen();
    const all = [...this.charges.values()];
    if (all.some((charge) => charge.wish.attempt === wish.attempt))
      throw new RuntimeError("ERR_COMMAND_CONFLICT", "this attempt has a charge already");
    const counted = all.filter(({ state }) => state !== "refunded");
    const { max_tokens, max_cost_usd } = this.#run.contract.caps;
    const tokens = counted.reduce((sum, charge) => sum + charge.tokens, wish.tokensHigh);
    const cost = counted.reduce(
      (sum, charge) => sum + (charge.costUsd ?? 0),
      wish.costUsdHigh ?? 0,
    );
    if (tokens > (max_tokens ?? Number.POSITIVE_INFINITY))
      throw new RuntimeError("ERR_BUDGET_EXHAUSTED", `the run allows ${max_tokens} tokens`);
    if (cost > (max_cost_usd ?? Number.POSITIVE_INFINITY) + 1e-9)
      throw new RuntimeError("ERR_BUDGET_EXHAUSTED", `the run allows ${max_cost_usd} US dollars`);
    const id = `charge-${this.charges.size + 1}`;
    const { tokensHigh, costUsdHigh: costUsd } = wish;
    this.charges.set(id, { wish, state: "reserved", tokens: tokensHigh, costUsd });
    return id;
  }

  async settleCharge(chargeId: string, end: AttemptEnd): Promise<void> {
    this.#mustHold();
    const charge = this.charges.get(chargeId);
    if (charge === undefined) throw new RuntimeError("ERR_NOT_FOUND", "no charge has this ID");
    if (charge.state !== "reserved" && !(charge.state === "uncertain" && end.outcome === "used"))
      throw new RuntimeError("ERR_INVALID_TRANSITION", `the charge is ${charge.state}`);
    if (end.outcome === "not_made") {
      this.charges.set(chargeId, { ...charge, state: "refunded" });
      return;
    }
    const { atMost } = end;
    const known = end.outcome === "used" ? end : { tokens: null, costUsd: null };
    const isKnown = known.tokens !== null && (known.costUsd !== null || charge.costUsd === null);
    const left = Math.min(charge.costUsd ?? 0, atMost.costUsd ?? Number.POSITIVE_INFINITY);
    this.charges.set(chargeId, {
      wish: charge.wish,
      state: isKnown ? "settled" : "uncertain",
      tokens: known.tokens ?? Math.min(charge.tokens, atMost.tokens ?? Number.POSITIVE_INFINITY),
      costUsd: known.costUsd ?? (charge.costUsd === null ? null : left),
    });
  }

  /** Nobody knows whether an attempt was made whose worker is gone. */
  #leaveCharges(): void {
    for (const [id, charge] of this.charges)
      if (charge.state === "reserved") this.charges.set(id, { ...charge, state: "uncertain" });
  }

  async account(): Promise<RunAccount> {
    return { openEffects: this.#open(), approvals: [] };
  }

  async keep(content: string): Promise<readonly string[]> {
    return this.#keep(content);
  }

  #keep(content: string): readonly string[] {
    return piecesOf(content).map((piece) => {
      const digest = createHash("sha256").update(piece).digest("hex");
      this.#record.blobs.set(digest, Buffer.from(piece));
      return handleOf(digest);
    });
  }

  async read(handles: readonly string[]): Promise<string> {
    const pieces = handles.map((handle) => {
      const piece = this.#record.blobs.get(digestIn(handle));
      if (piece === undefined)
        throw new RuntimeError("ERR_NOT_FOUND", "no content has this handle");
      return piece;
    });
    return Buffer.concat(pieces).toString("utf8");
  }

  async receipt(): Promise<ResultReceipt | null> {
    return this.#run.receipt ?? null;
  }

  async finish(receipt: ResultReceipt): Promise<ResultReceipt> {
    this.#mustHold();
    if (this.#run.receipt !== undefined) return this.#run.receipt;
    decode("ResultReceipt", receipt);
    if (JSON.stringify(receipt.outstanding_effects) !== JSON.stringify(this.#open())) {
      throw new RuntimeError("ERR_CONTRACT_RULE", "the receipt must list the open effects");
    }
    if (receipt.terminal_state === "succeeded") this.#maySucceed(receipt);
    this.#end(receipt);
    return receipt;
  }

  async close(): Promise<void> {
    // intentionally empty: there is no connection to close
  }

  /** What `run.cancel` does from outside. */
  cancelFromOutside(reason = "user_cancelled"): void {
    const at = new Date(this.#now()).toISOString();
    const unknown = null;
    this.#end({
      run_id: this.runId,
      terminal_state: "cancelled",
      state_reason: reason,
      checks: [],
      evidence: [],
      base_revision: this.#run.contract.base_revision,
      approvals: [],
      outstanding_effects: this.#open(),
      started_utc: this.#run.created_at,
      finished_utc: at,
      usage: {
        input_uncached_tokens: unknown,
        input_cached_tokens: unknown,
        output_tokens: unknown,
        cost_usd: unknown,
      },
      corrections: [],
      rollback_available: false,
    });
    this.#interruption.abort({ kind: "ended" } satisfies Interruption);
  }

  #end(receipt: ResultReceipt): void {
    this.#move(receipt.terminal_state, receipt.state_reason);
    this.#leaveCharges();
    this.#run = { ...this.#run, receipt };
    this.#write(receipt.terminal_state === "succeeded" ? "done" : "error", {
      terminal_state: receipt.terminal_state,
      ...(receipt.state_reason === undefined ? {} : { state_reason: receipt.state_reason }),
    });
  }

  #maySucceed(receipt: ResultReceipt): void {
    for (const check of this.#run.contract.acceptance_checks) {
      const passed = receipt.checks.some(
        (result) => result.check_id === check.check_id && result.outcome === "passed",
      );
      if (check.required && !passed) {
        throw new RuntimeError(
          "ERR_CONTRACT_RULE",
          `required check ${check.check_id} did not pass`,
        );
      }
    }
    if (this.#open().length > 0) {
      throw new RuntimeError("ERR_RECONCILE_REQUIRED", "the run has open effects");
    }
  }

  #open(): EffectRef[] {
    return [...this.effects.values()].filter((effect) => NEXT_EFFECT[effect.state] !== undefined);
  }

  #ended(): boolean {
    return ENDED.includes(this.#run.state);
  }

  /** Every write of a worker names its lease, so one that lost the run writes nothing. */
  #mustHold(): void {
    if (this.#run.lease_epoch !== this.#epoch) {
      throw new RuntimeError("ERR_STALE_LEASE", "another worker holds this run");
    }
  }

  #mustBeOpen(): void {
    this.#mustHold();
    if (this.#ended()) throw new RuntimeError("ERR_INVALID_TRANSITION", "the run has ended");
  }

  #mayAct(): void {
    if (this.#run.state === "reconciling") {
      throw new RuntimeError("ERR_RECONCILE_REQUIRED", "the run has open effects");
    }
  }

  #move(to: RunState, reason: string | undefined): void {
    const from = this.#run.state;
    const allowed = to === "reconciling" ? !this.#ended() : (MOVES[from] ?? []).includes(to);
    if (!allowed)
      throw new RuntimeError("ERR_INVALID_TRANSITION", `${from} does not move to ${to}`);
    if (from === "reconciling" && !ENDED.includes(to) && this.#open().length > 0) {
      throw new RuntimeError("ERR_RECONCILE_REQUIRED", "the run has open effects");
    }
    const { state_reason: _before, ...rest } = this.#run;
    this.#run = { ...rest, state: to, ...(reason === undefined ? {} : { state_reason: reason }) };
  }

  #change(effectId: string, to: EffectRef["state"]): void {
    const effect = this.effects.get(effectId);
    if (effect === undefined) throw new RuntimeError("ERR_NOT_FOUND", "no effect has this ID");
    if (!(NEXT_EFFECT[effect.state] ?? []).includes(to)) {
      throw new RuntimeError("ERR_INVALID_TRANSITION", `an effect is ${effect.state}, not ${to}`);
    }
    this.effects.set(effectId, { ...effect, state: to });
  }

  #write(event_type: RunEvent["event_type"], payload: object): number {
    const run_seq = this.events.length + 1;
    const ts_utc = new Date(this.#now()).toISOString();
    // A copy, as over the wire: what the worker changes later does not change the record.
    const kept = JSON.parse(JSON.stringify(payload));
    this.events.push(
      decode("RunEvent", {
        schema_version: "1.0.0",
        run_id: this.runId,
        session_id: this.#run.session_id,
        run_seq,
        ts_utc,
        event_type,
        payload: kept,
      }),
    );
    this.#run = { ...this.#run, last_seq: run_seq, updated_at: ts_utc };
    return run_seq;
  }
}

function newRecord(contract: Run["contract"], nowMs: number): MemoryRecord {
  const at = new Date(nowMs).toISOString();
  return {
    run: {
      run_id: contract.run_id,
      session_id: contract.session_id,
      project_id: contract.project.project_id,
      contract,
      contract_revision: contract.contract_revision,
      state: "accepted",
      last_seq: 0,
      lease_epoch: 1,
      created_at: at,
      updated_at: at,
    },
    events: [],
    effects: new Map(),
    entries: [],
    blobs: new Map(),
    waiting: new Map(),
    charges: new Map(),
  };
}

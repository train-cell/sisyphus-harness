/**
 * A question of the program to the model of the run, beside the conversation (plan §7.3, §8.5): who shortens a conversation can let the model write
 * the summary. It has no tool, goes out once and never again, and nothing of it is in the conversation. It waits in the same line as the other
 * requests of the run, is paid from the same budget and stands in the record, so a worker that takes the run over has counted it too. A limit or a
 * failure ends the question and never the run: whoever has asked can do without the answer.
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { Clock } from "../clock.ts";
import { RuntimeError } from "../errors.ts";
import type { RunStore } from "../kernel/run-store.ts";
import type { Admitted, ModelInfo, ProviderAdapter } from "../providers/types.ts";
import { estimateTokens, leastAnswerOf, type Weight } from "../providers/weight.ts";
import { type Journal, saidIn } from "./journal.ts";
import { answerWithoutKeys } from "./keyless.ts";
import { type Attempted, endOf, waitAfter } from "./model-call.ts";
import type { AskAside } from "./ports.ts";
import type { Line } from "./run-task.ts";
import type { RunSettings } from "./settings.ts";
import { type AttemptUse, Sizes, type Spend } from "./spend.ts";

/** A question goes out. If nothing more is heard of it, it has used `most`. */
export const ASIDE_ASKED = "aside_asked";
/** What a question has used, whatever became of it. */
export const ASIDE = "aside";

/** The budget of one attempt, and the numbers by which it was taken. */
export interface Paid extends Admitted {
  readonly inputTokens: number;
}

export interface AsidesDeps {
  readonly provider: ProviderAdapter;
  readonly settings: RunSettings;
  readonly store: RunStore;
  readonly journal: Journal;
  readonly clock: Clock;
  readonly line: Line | undefined;
  readonly spend: () => Spend;
  readonly measured: (done: Attempted, paid: Paid | null) => AttemptUse;
  readonly traced: (turn: number, done: Attempted, paid: Paid | null) => void;
}

export class Asides {
  readonly #deps: AsidesDeps;
  readonly #over = new AbortController();
  readonly #open = new Set<Promise<void>>();

  constructor(deps: AsidesDeps) {
    this.#deps = deps;
  }

  /** What the conversation of this turn may ask. */
  at(model: ModelInfo, turn: number): AskAside {
    return (question, signal) => {
      const stops = AbortSignal.any([signal, this.#over.signal]);
      const asked = this.#ask(model, turn, question, stops);
      const ended: Promise<void> = asked.then(
        () => void this.#open.delete(ended),
        () => void this.#open.delete(ended), // intentionally ignored: whoever has asked hears of it
      );
      this.#open.add(ended);
      return asked;
    };
  }

  /** Nobody needs an answer any more. When this is over, each question has said what it has used. */
  async end(): Promise<void> {
    this.#over.abort(new RuntimeError("ERR_ASIDE_DROPPED", "the run is over"));
    await Promise.all(this.#open);
  }

  async #ask(
    model: ModelInfo,
    turn: number,
    { system, user }: Parameters<AskAside>[0],
    signal: AbortSignal,
  ): Promise<string> {
    const { provider, settings, store, journal, clock, line } = this.#deps;
    const spend = this.#deps.spend();
    signal.throwIfAborted();
    const messages: Message[] = [{ role: "user", content: user, timestamp: clock.now() }];
    const context = normalizeContext({ systemPrompt: system, messages });
    const most = Math.min(settings.maxOutputTokens, model.maxOutputTokens);
    const tokens = estimateTokens(new Sizes().of(context.messages));
    this.#room({ tokens, mostInputTokens: tokens }, most);
    const leave = (await line?.enter(signal)) ?? (() => undefined);
    try {
      const { seq } = await journal.event({
        type: "status",
        payload: { phase: ASIDE_ASKED, turn, most: spend.measure(null, true, tokens, most) },
      });
      let paid: Paid | null = null;
      let refused: unknown = null;
      const quiet = new AbortController();
      const startedMs = clock.now();
      const key = provider.keys?.first(startedMs);
      const attempt = provider.stream({
        ...{ model, context, maxOutputTokens: most, cache: false },
        ...(key === undefined ? {} : { key }),
        ...(settings.effort === undefined ? {} : { effort: settings.effort }),
        signal: AbortSignal.any([signal, quiet.signal]),
        admit: async (weight) => {
          try {
            const room = this.#room(weight, most);
            const chargeId = await store.reserve({
              attempt: spend.nextAttempt(),
              providerId: provider.id,
              modelId: model.id,
              tokensHigh: weight.tokens + room,
              costUsdHigh: spend.highestCost(weight, room),
            });
            paid = { chargeId, maxOutputTokens: room, inputTokens: weight.tokens };
          } catch (error) {
            refused = error;
          }
          return paid;
        },
      });
      let stopTimer = clock.after(settings.patience.firstEventMs, () => quiet.abort());
      let outputBytes = 0;
      let firstMs: number | null = null;
      let lastMs: number | null = null;
      let pieces = 0;
      for await (const event of attempt.events) {
        stopTimer();
        stopTimer = clock.after(waitAfter(event, provider.dialects, settings.patience), () =>
          quiet.abort(),
        );
        if (!("delta" in event)) continue;
        outputBytes += Buffer.byteLength(String(event.delta));
        pieces += 1;
        lastMs = clock.now();
        firstMs ??= lastMs;
      }
      stopTimer();
      const answer = await attempt.events.result();
      const done = { attempt, outputBytes, timing: { startedMs, firstMs, lastMs, pieces } };
      const use = this.#deps.measured(done, paid);
      spend.add(use);
      this.#deps.traced(turn, done, paid);
      if (paid !== null)
        await store.settleCharge((paid as Paid).chargeId, endOf(done, use, spend.costOf(use)));
      await journal.event({ type: "status", payload: { phase: ASIDE, of: seq, turn, use } });
      signal.throwIfAborted();
      if (refused !== null) throw refused;
      mustBeWhole(attempt, answer);
      return saidIn(await answerWithoutKeys(store, answer));
    } finally {
      leave();
    }
  }

  /** How long the answer may become. It throws when a limit of the run leaves no room for one. */
  #room(weight: Weight, most: number): number {
    const least = leastAnswerOf(this.#deps.provider.dialects);
    const room = this.#deps.spend().room(weight, most, least);
    if (typeof room === "number") return room;
    throw new RuntimeError("ERR_BUDGET_EXHAUSTED", `the run has reached its ${room}`);
  }
}

/** Half an answer, or one that wants to call something, is no answer to a question that has no tool. */
function mustBeWhole({ wire }: Attempted["attempt"], { stopReason }: AssistantMessage): void {
  const { ended, cutByLength, tooLarge, calls } = wire();
  if (stopReason === "stop" && ended && !cutByLength && !tooLarge && calls.length === 0) return;
  throw new RuntimeError("ERR_ASIDE_BROKEN", "the model has given no whole answer");
}

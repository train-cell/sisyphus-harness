/**
 * A question of the model on its way to the person (plan §7.6). It stands in the record of the run, so every surface that follows the run shows it,
 * and the answer is a message for the run, from wherever it comes: the line below the conversation, the page, the phone, or whoever sits at this
 * terminal. There is no second way for the words of a person, and none of them is a permission.
 */
import { setTimeout as pause } from "node:timers/promises";
import type { NewEvent, SessionMessages } from "@harness/runtime";
import type { AskDesk, AskEnd, AskedWords } from "@harness/tools";
import { ASKS, ASKS_OVER } from "../show/asked.ts";
import { mayAllow, type Sitting } from "./approver.ts";

const LOOK_EVERY_MS = 400;

export interface RunAskerOptions {
  readonly runId: string;
  readonly messages: Pick<SessionMessages, "waiting" | "steer">;
  readonly sitting: Sitting | null;
  /** How long it waits for a message from elsewhere when nobody sits here. */
  readonly patienceMs: number;
  readonly tell: (event: NewEvent) => Promise<unknown>;
}

/** Null when nobody could answer: a run of a script has no such tool. */
export const askerOf = (options: RunAskerOptions): AskDesk | null =>
  mayAllow(options.sitting) || options.patienceMs > 0 ? new RunAsker(options) : null;

class RunAsker implements AskDesk {
  readonly #options: RunAskerOptions;
  /** A model can ask twice in one answer. A person hears one question after the other. */
  #last: Promise<unknown> = Promise.resolve();
  /** Messages that have answered a question of the same answer of the model. They wait until all its calls have ended. */
  readonly #taken = new Set<string>();

  constructor(options: RunAskerOptions) {
    this.#options = options;
  }

  ask(words: AskedWords, signal: AbortSignal): Promise<AskEnd> {
    const mine = this.#last.then(() => this.#ask(words, signal));
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  async #ask(words: AskedWords, signal: AbortSignal): Promise<AskEnd> {
    signal.throwIfAborted();
    const { tell } = this.#options;
    // Words that the model has not read yet may say what it wants to ask, or that something else is wanted.
    if ((await this.#new()).length > 0) return "earlier";
    await tell({
      type: "status",
      payload: { phase: ASKS, question: words.question, choices: [...words.choices] },
    });
    let answer: AskEnd = "nobody";
    try {
      if (await this.#isAnswered(words, signal)) answer = "answered";
      for (const id of answer === "answered" ? await this.#new() : []) this.#taken.add(id);
    } finally {
      const told = tell({ type: "status", payload: { phase: ASKS_OVER, answer } });
      // intentionally ignored: the record of a run that was stopped can be closed already, and its end says that the question is over
      await (signal.aborted ? told.catch(() => undefined) : told);
    }
    signal.throwIfAborted();
    return answer;
  }

  /** Whichever comes first: words from anywhere, whoever sits here, or the end of the time. */
  async #isAnswered(words: AskedWords, signal: AbortSignal): Promise<boolean> {
    const { sitting, patienceMs } = this.#options;
    const over = new AbortController();
    const either = AbortSignal.any([signal, over.signal]);
    try {
      const ways = [this.#message(either)];
      if (!mayAllow(sitting)) ways.push(late(patienceMs, either));
      else if (sitting.words !== undefined) ways.push(this.#here(sitting.words, words, either));
      return await Promise.race(ways);
    } finally {
      over.abort();
    }
  }

  /** Whoever sits here has typed something, or nothing. Their words take the way of every message. */
  async #here(
    read: NonNullable<Sitting["words"]>,
    words: AskedWords,
    signal: AbortSignal,
  ): Promise<boolean> {
    const typed = (await read(words, signal))?.trim() ?? "";
    if (typed === "" || signal.aborted) return false;
    await this.#options.messages.steer(this.#options.runId, typed);
    return true;
  }

  /** A message for this run is there. It stays in the line: the loop brings it into the conversation after this call. */
  async #message(signal: AbortSignal): Promise<boolean> {
    while (!signal.aborted) {
      if ((await this.#new()).length > 0) return true;
      await pause(LOOK_EVERY_MS, null, { signal }).catch(() => null); // intentionally ignored: the loop looks at the signal
    }
    return false;
  }

  /** The words for this run that wait and have answered no question. */
  async #new(): Promise<readonly string[]> {
    const { messages, runId } = this.#options;
    return (await messages.waiting()).flatMap((one) =>
      one.kind === "steer" && one.runId === runId && !this.#taken.has(one.id) ? [one.id] : [],
    );
  }
}

const late = (patienceMs: number, signal: AbortSignal): Promise<false> =>
  // intentionally ignored: it ends early when the question is over, and then nobody looks at it
  pause(patienceMs, false as const, { signal }).catch(() => false as const);

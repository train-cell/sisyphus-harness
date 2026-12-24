/**
 * Answers that somebody who reads along has ended (`StreamWatch`, plan 7.6). Such an answer is over for the vendored loop, and
 * nothing of it is in the conversation. The run goes on from the conversation before it, with the new words at its end.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { Journal } from "./journal.ts";
import type { Interjection, StreamPiece, StreamWatch } from "./ports.ts";
import type { AttemptUse } from "./spend.ts";

export interface StoppedAnswersOptions {
  readonly watch: StreamWatch | undefined;
  /** In one run. After that nobody reads along any more, so the run always comes to its end. */
  readonly most: number;
  readonly journal: Journal;
  /** Whether a call may be changing something right now. */
  readonly isChanging: () => boolean;
}

export class StoppedAnswers {
  readonly #options: StoppedAnswersOptions;
  /** The conversation of the last request. */
  #asked: readonly Message[] = [];
  #said: Interjection | null = null;
  #count = 0;

  constructor(options: StoppedAnswersOptions) {
    this.#options = options;
  }

  /** What the workers before this one have stopped. */
  countAgain(stops: number): void {
    this.#count = stops;
  }

  /** Before each request. The loop puts the answer into its own list while it comes in, so this one is a copy. */
  asks(messages: readonly Message[]): void {
    this.#asked = [...messages];
  }

  /** Whoever reads along with one attempt. Null: nobody does. */
  reader(turn: number): ((piece: StreamPiece) => boolean) | null {
    const { watch, most, isChanging } = this.#options;
    if (this.#count >= most) return null;
    const watcher = watch?.begin({ turn, messages: this.#asked }) ?? null;
    if (watcher === null) return null;
    return (piece) => {
      const said = watcher.see(piece);
      // What changes something right now is not left alone. The words then wait for another answer.
      if (said === null || isChanging()) return false;
      this.#said = said;
      return true;
    };
  }

  async stopped(turn: number, use: AttemptUse): Promise<void> {
    this.#count += 1;
    await this.#options.journal.stopped(turn, this.#said?.name ?? "", use);
  }

  /** From where the run goes on, once for each stopped answer. */
  take(): { readonly before: readonly Message[]; readonly text: string } | null {
    const said = this.#said;
    this.#said = null;
    return said === null ? null : { before: this.#asked, text: said.text };
  }
}

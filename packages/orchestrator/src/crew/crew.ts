/**
 * Several workers on one task (plan §8.3, H4). Each one gets a part that is ready, a copy of the project and a run with rights for its part
 * only. Its work is tried in the stage together with everything accepted before, and it becomes a part of the whole or goes back with the
 * reason. What was accepted once is never lost by what happens to another part.
 *
 * Nobody waits with a model or with a timer. The one loop that gives out the work sleeps until the board changes.
 */
import type { Board } from "../board/board.ts";
import type { Card } from "../board/card.ts";
import { outside, sharedPlace } from "../board/scope.ts";
import {
  type BoardState,
  type CardNow,
  cardOn,
  hasEnded,
  isReady,
  isStuck,
} from "../board/state.ts";
import { boardTool } from "../board/tool.ts";
import type { Look } from "../external/look.ts";
import {
  type Copy,
  carryOver,
  ignoredIn,
  keep,
  type Stage,
  unlock,
  type Work,
} from "../stage/stage.ts";
import { endOf } from "../text.ts";
import type { Ended, Errand, Hands, Judge } from "./hands.ts";
import { errandText } from "./words.ts";

/** After so many failures of a part nobody tries it again by itself (plan H4, "2 failed tries"). */
export const MOST_TRIES = 2;
export const MOST_WORKERS = 4;
/** Of a longer answer the record of the board has the end. All of it is in the conversation of the worker. */
const MOST_LETTERS = 20_000;
/** One line of the record has 64 KiB for everything, and a letter can need several of them. */
const MOST_BYTES = 56 * 1024;
const MOST_NAMES_BYTES = 32 * 1024;

export interface CrewOptions {
  /** The whole task in the words of the person. */
  readonly goal: string;
  readonly board: Board;
  readonly stage: Stage;
  readonly hands: Hands;
  readonly judge: Judge;
  /** Reads the work of a program that is not ours, after the checks. */
  readonly look: Look;
  /** How many workers there are at most. */
  readonly width: number;
  /** For the person: what cannot be done and stops nobody. */
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

export class Crew {
  readonly #options: CrewOptions;
  readonly #width: number;
  /** One look at finished work after the other, because there is one stage. */
  #judging: Promise<unknown> = Promise.resolve();

  constructor(options: CrewOptions) {
    this.#options = options;
    this.#width = Math.max(1, Math.min(MOST_WORKERS, options.width));
  }

  /**
   * Works until every part has ended or can never begin. With `more` it goes on until that signal, because parts can still come. It throws
   * `TaskOver` when the task is over, and any other error when the program itself is broken. Then the others are stopped too, and the board
   * says where somebody can go on.
   */
  async work(more?: AbortSignal): Promise<void> {
    const { board, signal } = this.#options;
    const broken = new AbortController();
    const stop = AbortSignal.any([signal, broken.signal]);
    const running = new Set<Promise<void>>();
    const begin = (work: Promise<void>) => {
      const mine = work
        .catch((error: unknown) => broken.abort(error))
        .finally(() => running.delete(mine));
      running.add(mine);
    };
    try {
      await this.inStage(() => this.#options.stage.tidy());
      // First what an earlier worker of this task has left.
      for (const one of board.state.cards) {
        if (one.state === "working") begin(this.#goOn(one, stop));
        if (one.state === "handed_in") begin(this.#judge(one.card.id, stop));
      }
      const waiting = more === undefined ? stop : AbortSignal.any([stop, more]);
      for (;;) {
        const next = await board.until((now) => this.#next(now, more === undefined), waiting);
        if (next === "nothing") break;
        // The others begin when the first one has its first answer. What all of them say first is in the cache of the provider then.
        const isFirst = !board.state.cards.some(({ state }) => state === "working");
        const { answered, work } = await this.#begin(next, stop);
        begin(work);
        if (isFirst) await Promise.race([answered, work.catch(() => undefined)]); // intentionally ignored: `begin` has heard it
      }
    } catch (error) {
      if (more?.aborted !== true || stop.aborted) broken.abort(error);
    }
    while (running.size > 0) await Promise.all(running);
    if (stop.aborted) throw stop.reason;
  }

  /** A part that somebody can begin with, or `nothing` when that will never be so again. */
  #next(now: BoardState, isAll: boolean): Card | "nothing" | null {
    const working = now.cards.filter(({ state }) => state === "working").length;
    const ready = now.cards.find(({ card }) => isReady(now, card.id));
    if (ready !== undefined) return working < this.#width ? ready.card : null;
    const isOver = now.cards.every((one) => hasEnded(one) || isStuck(now, one.card.id));
    return isAll && isOver ? "nothing" : null;
  }

  /** Takes the part, and answers when it is taken. The work goes on. */
  async #begin(
    card: Card,
    stop: AbortSignal,
  ): Promise<{ readonly answered: Promise<void>; readonly work: Promise<void> }> {
    const { board, stage, hands, goal } = this.#options;
    const run_id = hands.newRunId();
    // Also whoever changes nothing gets a copy, because the stage moves while it reads.
    const place = stage.placeFor(card.id, cardOn(board.state, card.id).takes + 1);
    const base = await stage.head();
    await board.write({ change: "take", card: card.id, run_id, ...place, base });
    const answered = Promise.withResolvers<void>();
    const work = async () => {
      const copy = { ...place, base };
      await stage.copy(copy);
      const now = cardOn(board.state, card.id);
      const earlier =
        now.commit === null ? "none" : (await carryOver(copy, now.commit)) ? "there" : "gone";
      const text = errandText(goal, board.state, now, earlier);
      const errand = this.#errand(now, copy, text);
      // Whoever goes on with the task finds a part that somebody took and never began.
      stop.throwIfAborted();
      const ended = await hands.work(errand, this.#listening(now, answered.resolve), stop);
      await this.#finish(now, ended, stop);
    };
    return { answered: answered.promise, work: work() };
  }

  /** What became of a worker that somebody else has begun. */
  async #goOn(now: CardNow, stop: AbortSignal): Promise<void> {
    const { board, stage, hands, goal } = this.#options;
    const copy = copyOf(now);
    const errand = this.#errand(now, copy, errandText(goal, board.state, now, "none"));
    const ended = await hands.goOn(
      errand,
      this.#listening(now, () => undefined),
      stop,
    );
    if (ended !== null) return this.#finish(now, ended, stop);
    // The copy may be there or not, or a part of it. The next worker gets a new one.
    await stage.undo(copy);
    const { id } = now.card;
    await stage.forget(id, [now.takes]);
    await board.write({ change: "return", card: id, why: "its run never began", failed: false });
  }

  #errand({ card }: CardNow, { folder }: Copy, goal: string): Errand {
    const { board } = this.#options;
    const { owner } = cardOn(board.state, card.id);
    return {
      ...{ run_id: owner?.run_id ?? "", role: "worker", title: `${card.id}: ${card.title}` },
      ...{ goal, folder },
      ...{ scope: card.scope, done: card.done, session_id: null },
      // A program of somebody else has its own tools, and none of ours.
      ...(card.by === undefined
        ? { tools: [boardTool(board, card.id)] }
        : { tools: [], by: card.by }),
    };
  }

  #listening({ card }: CardNow, answered: () => void) {
    const { board } = this.#options;
    return {
      answered,
      began: async (owner: { lease_epoch: number; session_id: string }) => {
        const run_id = cardOn(board.state, card.id).owner?.run_id ?? "";
        await board.write({ change: "begin", card: card.id, run_id, ...owner });
      },
    };
  }

  /** Keeps the work of a run that has ended, whatever its end was, and has it judged. */
  async #finish({ card }: CardNow, ended: Ended, stop: AbortSignal): Promise<void> {
    const { board } = this.#options;
    const now = cardOn(board.state, card.id);
    const copy = copyOf(now);
    const { outcome, over } = ended;
    const why = outcome === "done" ? null : (ended.why ?? "it has not done its part");
    if (outcome === "uncertain" && over === undefined) {
      // What it has written stays where it is, for whoever looks.
      await board.write({ change: "uncertain", card: card.id, why: why ?? "" });
      return;
    }
    let kept: Awaited<ReturnType<typeof keep>>;
    let problem = why;
    try {
      // Its run has ended, so nobody else writes there.
      await unlock(copy.folder);
      kept = await keep(copy, workOf(now));
    } catch (error) {
      kept = { commit: null, files: [] };
      problem ??= messageOf(error);
    }
    if (over !== undefined) throw over;
    const { run_id } = workOf(now);
    const { commit } = kept;
    let { files } = kept;
    if (bytesOf(files) > MOST_NAMES_BYTES) {
      problem ??= `it has changed ${files.length} files, and that is more than the record of one part can name. It has to be done with fewer files`;
      files = [];
    }
    const answer = endIn(ended.answer, MOST_BYTES - bytesOf([files, problem]));
    await board.write({
      ...{ change: "hand_in", card: card.id, run_id, answer, why: problem },
      ...{ commit, files },
    });
    if (outcome !== "stopped") return this.#judge(card.id, stop);
    await board.write({ change: "return", card: card.id, why: why ?? "", failed: false });
    await this.#drop(cardOn(board.state, card.id));
  }

  /** Whoever wants something of the stage has it alone, with everything accepted so far. */
  inStage<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#judging.then(work);
    this.#judging = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  #judge(id: string, stop: AbortSignal): Promise<void> {
    return this.inStage(async () => {
      stop.throwIfAborted();
      await this.#decide(cardOn(this.#options.board.state, id), stop);
    });
  }

  /** Tries the work together with everything that was accepted before. */
  async #decide(now: CardNow, stop: AbortSignal): Promise<void> {
    const { board, stage, judge, look } = this.#options;
    const { card, commit, files, why } = now;
    const copy = copyOf(now);
    const work = workOf(now);
    const accept = async (accepted: string | null) => {
      await board.write({ change: "accept", card: card.id, commit: accepted });
      if (await this.#drop(now)) await stage.forget(card.id, takesOf(now));
    };
    if (why !== null) return this.#back(now, why);
    const strange = outside(files, card.scope);
    if (strange.length > 0)
      return this.#back(
        now,
        `it has changed what is not its own: ${strange.slice(0, 10).join(", ")}`,
      );
    if (commit === null) {
      const wrong = card.done.length === 0 ? null : await judge(card.done, stop);
      await stage.back();
      return wrong === null ? accept(null) : this.#back(now, wrong);
    }
    // A worker that was lost right after the branch had moved has done all but the last line of the board.
    const there = await stage.holds(work, copy.base);
    if (there !== null) return accept(there);
    await stage.back();
    const tried = await stage.put(commit, work);
    if ("conflicts" in tried)
      return this.#back(
        now,
        `it does not fit to what the others have changed in ${tried.conflicts.join(", ")}`,
      );
    let wrong: string | null;
    try {
      wrong = await judge(card.done, stop);
      if (wrong === null && card.by !== undefined) {
        // Its own code has run in the checks, and could have put something else there for whoever reads it.
        await stage.asTried(tried.commit);
        wrong = await look(now, tried.commit);
      }
      stop.throwIfAborted();
    } catch (error) {
      await stage.back();
      throw error;
    }
    if (wrong !== null) {
      await stage.back();
      return this.#back(now, wrong);
    }
    await stage.accept(tried.commit);
    await accept(tried.commit);
  }

  async #back(now: CardNow, why: string): Promise<void> {
    const { board, note } = this.#options;
    const card = now.card.id;
    const isOver = now.failures + 1 >= MOST_TRIES;
    await board.write(
      isOver ? { change: "give_up", card, why } : { change: "return", card, why, failed: true },
    );
    if (isOver && now.commit !== null)
      note(`what was done of ${card} is on the branch ${copyOf(now).branch}`);
    // Its commit is what counts, and the next worker gets it from there.
    await this.#drop(now);
  }

  /** Takes the copy of a worker away. It stays when something of the work is in no commit, and then the person reads where it is. */
  async #drop(now: CardNow): Promise<boolean> {
    const { stage, note } = this.#options;
    const copy = copyOf(now);
    const { id, scope } = now.card;
    try {
      const ignored = (await ignoredIn(copy)).filter((name) => sharedPlace([name], scope) !== null);
      // A whole folder inside of its places is what programs build. Everything else can be work.
      const isBuilt = (name: string) => name.endsWith("/") && outside([name], scope).length === 0;
      const isNamed = (name: string) => outside(scope, [name]).length < scope.length;
      const built = ignored.filter((name) => isBuilt(name) && !isNamed(name));
      const work = ignored.filter((name) => !built.includes(name));
      if (built.length > 0)
        note(`${id}: git ignores ${namesOf(built)}, so nothing of it was taken`);
      if (work.length > 0) {
        note(
          `${id}: git ignores ${namesOf(work)}, so it is in no commit. It is still in ${copy.folder}`,
        );
        return false;
      }
      await stage.drop(copy);
      return true;
    } catch (error) {
      note(`the copy ${copy.folder} is still there: ${messageOf(error)}`);
      return false;
    }
  }
}

/** As the record writes it. */
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** The end of a text, as much of it as has room there. */
function endIn(text: string, bytes: number): string {
  let letters = MOST_LETTERS;
  while (letters > 100 && bytesOf(endOf(text, letters)) > bytes) letters = Math.floor(letters / 2);
  return endOf(text, letters);
}

function copyOf({ card, owner }: CardNow): Copy {
  const { folder, branch, base } = owner ?? {};
  if (folder == null || branch == null || base == null)
    throw new TypeError(`the part ${card.id} has no copy`);
  return { folder, branch, base };
}

/** The numbers of all workers that this part has had. */
const takesOf = ({ takes }: CardNow): readonly number[] =>
  Array.from({ length: takes }, (_, at) => at + 1);

const workOf = ({ card, owner }: CardNow): Work => ({
  ...{ card: card.id, run_id: owner?.run_id ?? "", title: card.title },
});

const MOST_NAMES = 5;
const namesOf = (names: readonly string[]): string =>
  names.length <= MOST_NAMES
    ? names.join(", ")
    : `${names.slice(0, MOST_NAMES).join(", ")} and ${names.length - MOST_NAMES} more`;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

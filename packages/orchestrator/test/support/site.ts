/** A project with git, a stage and workers that a test plays. Git and the files are real. The runs are functions of the test. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContractTypes } from "@harness/protocol";
import { type NewEvent, TaskOver } from "@harness/runtime";
import { Board } from "../../src/board/board.ts";
import { inOrder, type NewCard } from "../../src/board/card.ts";
import { cardOn } from "../../src/board/state.ts";
import { Crew } from "../../src/crew/crew.ts";
import type { Ended, Errand, Hands, Judge, Listening } from "../../src/crew/hands.ts";
import { Stage } from "../../src/stage/stage.ts";

type RunEvent = ContractTypes["RunEvent"];

export const git = (folder: string, ...words: string[]): string =>
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    encoding: "utf8",
  });
export const put = (folder: string, name: string, text: string): void => {
  mkdirSync(join(folder, name, ".."), { recursive: true });
  writeFileSync(join(folder, name), text);
};
export const read = (folder: string, name: string): string =>
  readFileSync(join(folder, name), "utf8");

export const card = (id: string, scope: string[], more: Partial<NewCard> = {}): NewCard => ({
  ...{ id, scope, title: `Μέρος ${id}`, goal: `Κάνε το ${id}`, done: [], after: [] },
  ...more,
});

export const done = (answer = "Έτοιμο."): Ended => ({
  ...{ outcome: "done", why: null, answer, session_id: null },
});
export const failed = (why: string): Ended => ({ ...done(""), outcome: "failed", why });
/** The whole task was stopped around it. */
export const stopped = (): Ended => ({ ...failed("stopped with the task"), outcome: "stopped" });
/** Nobody goes on after this. */
export const over = (reason: string): Ended => ({
  ...failed(reason),
  over: new TaskOver(reason === "user_cancelled" ? "cancelled" : "budget_exhausted", reason),
});

/** What a worker does in its copy. `at` counts the workers of this part from 1. */
export type Play = (
  errand: Errand,
  at: number,
  around: { readonly signal: AbortSignal; readonly answered: () => void },
) => Promise<Ended> | Ended;

export class Site {
  readonly place: string;
  readonly project: string;
  readonly base: string;
  stage: Stage;
  readonly events: RunEvent[] = [];
  board: Board;
  readonly notes: string[] = [];
  /** Every run that somebody has begun, in order. */
  readonly errands: Errand[] = [];
  /** How many were at work together, at most. */
  most = 0;
  /** From here on no line of the record can be written, as when the program is gone. */
  isDead: (event: NewEvent) => boolean = () => false;
  readonly stop = new AbortController();
  #working = 0;
  #runs = 0;
  readonly #ended = new Map<string, Ended>();
  readonly #existing = new Set<string>();

  private constructor(place: string) {
    this.place = place;
    this.project = join(place, "έργο");
    mkdirSync(this.project);
    git(this.project, "init", "--quiet", "-b", "main");
    put(this.project, "α.txt", "ένα\nδύο\nτρία\n");
    git(this.project, "add", ".");
    git(this.project, "commit", "--quiet", "-m", "first");
    this.base = git(this.project, "rev-parse", "HEAD").trim();
    git(this.project, "worktree", "add", "--quiet", "-b", "b/whole", join(place, "whole"));
    this.stage = new Stage(join(place, "whole"), "b/whole");
    this.board = new Board(this.#append);
  }

  static async open(): Promise<Site> {
    return new Site(await realpath(await mkdtemp(join(tmpdir(), "ομάδα-"))));
  }

  close = (): Promise<void> => rm(this.place, { recursive: true, force: true });

  readonly #append = async (event: NewEvent): Promise<void> => {
    await Promise.resolve();
    if (this.isDead(event)) {
      this.isDead = () => true;
      throw new Error("the program is gone");
    }
    const payload = JSON.parse(JSON.stringify(event.payload));
    this.events.push({ event_type: event.type, payload } as unknown as RunEvent);
  };

  async cards(...given: NewCard[]): Promise<void> {
    for (const one of inOrder(given)) await this.board.write({ change: "card", card: one });
  }

  /** Another program opens the task again, and knows only what is in the record and on the disk. */
  again(): void {
    this.isDead = () => false;
    this.stage = new Stage(this.stage.folder, this.stage.branch);
    this.board = new Board(this.#append, this.events);
  }

  /** The kernel has this run, but nobody works on it any more. */
  leave(run_id: string, ended?: Ended): void {
    this.#existing.add(run_id);
    if (ended !== undefined) this.#ended.set(run_id, ended);
  }

  crew(plays: Readonly<Record<string, Play>>, judge?: Judge, width = 4): Crew {
    const attempts = new Map<string, number>();
    const act = async (errand: Errand, listening: Listening, signal: AbortSignal) => {
      const [id = ""] = errand.title.split(":");
      const at = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, at);
      this.errands.push(errand);
      this.#existing.add(errand.run_id);
      this.#working += 1;
      this.most = Math.max(this.most, this.#working);
      try {
        await listening.began({ lease_epoch: 0, session_id: `s-${errand.run_id}` });
        const play = plays[id] ?? (() => done());
        const ended = await play(errand, at, { signal, answered: listening.answered });
        this.#ended.set(errand.run_id, ended);
        return ended;
      } finally {
        this.#working -= 1;
      }
    };
    const hands: Hands = {
      newRunId: () => {
        this.#runs += 1;
        return `run-${this.#runs}`;
      },
      work: act,
      goOn: async (errand, listening, signal) => {
        if (!this.#existing.has(errand.run_id)) return null;
        return this.#ended.get(errand.run_id) ?? act(errand, listening, signal);
      },
    };
    const options = {
      board: this.board,
      stage: this.stage,
      hands,
      width,
      signal: this.stop.signal,
    };
    return new Crew({
      look: async () => null,
      ...options,
      goal: "Όλη η δουλειά",
      judge: judge ?? (async () => null),
      note: (text) => this.notes.push(text),
    });
  }

  state = (id: string) => cardOn(this.board.state, id);
  states = (): Record<string, string> =>
    Object.fromEntries(this.board.state.cards.map((one) => [one.card.id, one.state]));
  /** What is accepted, as a file of the branch. Null when it is not there. */
  accepted(name: string): string | null {
    return git(this.project, "ls-tree", "-z", "b/whole", "--", name) === ""
      ? null
      : git(this.project, "show", `b/whole:${name}`);
  }
  /** Names of the folders and branches that are left. */
  left = () => ({
    folders: git(this.project, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice(line.lastIndexOf("/") + 1)),
    branches: git(this.project, "for-each-ref", "--format=%(refname:short)", "refs/heads")
      .trim()
      .split("\n"),
  });
  has = (name: string): boolean => existsSync(join(this.stage.folder, name));
  look = (name: string): string => read(this.stage.folder, name);
}

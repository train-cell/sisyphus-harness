/**
 * The test that a lesson becomes, and the two replays that decide about it (plan §9.2). The test is plain data and code of
 * ours judges it, so no model says of itself that it has learned.
 */
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { canonicalSha256 } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import { MemoryRunStore } from "../kernel/memory-store.ts";
import type { TaskContract } from "../loop/ports.ts";
import { type RunDeps, runTask } from "../loop/run-task.ts";
import { type Artifact, textFor } from "./draft.ts";
import type { Round } from "./history.ts";
import { counted, type Done, holds, workIn } from "./judge.ts";
import type { Expectation } from "./lesson.ts";
import { recordedIn, roundsOf } from "./record.ts";

export interface LessonTest {
  readonly test_id: string;
  /** What the harness is asked to do. It has nothing personal in it. */
  readonly request: string;
  /** The request needs work, so an answer in words alone does not pass. */
  readonly needs_work: boolean;
  readonly expects: readonly Expectation[];
}

/** `about` is the round that went wrong. */
export function testOf(request: string, expects: readonly Expectation[], about: Round): LessonTest {
  // What the person has refused was work too, so an answer in words alone is none.
  const acts = about.acts.map((act) => (act.refused === true ? { ...act, ok: true } : act));
  const needs_work = didWork({ ...about, acts });
  const test_id = `lesson-${canonicalSha256({ request, needs_work, expects }).slice(0, 16)}`;
  return { test_id, request, needs_work, expects };
}

const didWork = (done: Done): boolean =>
  done.acts.some(
    (act) =>
      counted(act) &&
      (act.kind === "write" || (act.kind === "command" && /\p{L}/u.test(workIn(act.target)))),
  );

export function passes(test: LessonTest, done: Done): boolean {
  if (done.ended !== "succeeded" || (test.needs_work && !didWork(done))) return false;
  return test.expects.every((item) => holds(item, done));
}

/**
 * Runs a request once, in a place where nothing real can be touched. `artifact` is the rule or skill that the run reads in place of
 * the store's copy, with its files. Null: the run reads what the store has. `about` is the run that went wrong: its model tries again.
 */
export type Replayer = (
  order: { readonly request: string; readonly artifact: Artifact | null; readonly about: string },
  signal: AbortSignal,
) => Promise<Done>;

/** A place for one replay, with its own copy of the project. */
export interface Room {
  /** The project here is the copy. */
  readonly contract: Omit<TaskContract, "run_id" | "session_id" | "goal">;
  readonly deps: Omit<RunDeps, "store" | "signal" | "steering" | "observe">;
  close(): Promise<void>;
}

export interface ReplayPlace {
  /** The real project. A room in it is refused. */
  readonly root: string;
  open(signal: AbortSignal): Promise<Room>;
}

/** Replays with the real loop. The record stays in memory, so a replay is never taken for work of the person. */
export function replayIn(place: ReplayPlace): Replayer {
  return async ({ request, artifact }, signal) => {
    signal.throwIfAborted();
    const room = await place.open(signal);
    try {
      const { root } = room.contract.project;
      const [real, copy] = await Promise.all([realPlace(place.root), realPlace(root)]);
      if (isBelow(copy, real) || isBelow(real, copy)) {
        throw new RuntimeError("ERR_LEARN_ROOM", "a replay needs its own copy of the project");
      }
      const contract: TaskContract = {
        ...room.contract,
        run_id: "replay",
        session_id: "replay",
        goal: request,
      };
      const now = room.deps.clock;
      const store = new MemoryRunStore(contract, now === undefined ? undefined : () => now.now());
      const { systemPrompt } = room.deps;
      const text = artifact === null ? null : textFor(artifact, contract.project.project_id);
      await runTask(contract, {
        ...room.deps,
        systemPrompt: text === null ? systemPrompt : `${systemPrompt}\n\n${text}`,
        store,
        signal,
      });
      signal.throwIfAborted();
      const round = (await roundsOf(recordedIn(store)))[0];
      if (round === undefined)
        throw new RuntimeError("ERR_LEARN_REPLAY", "the replay did not begin");
      return round;
    } finally {
      await room.close();
    }
  };
}

/** The one path of a folder, whatever links lead to it. The part of it that is not there yet stays as it is written. */
async function realPlace(path: string): Promise<string> {
  const whole = resolve(path);
  try {
    return await realpath(whole);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const above = dirname(whole);
  return above === whole ? whole : join(await realPlace(above), basename(whole));
}

const isBelow = (folder: string, root: string): boolean =>
  `${folder.replace(/\/+$/u, "")}/`.startsWith(`${root.replace(/\/+$/u, "")}/`);

export type Outcome =
  /** Fails without the lesson and passes with it. */
  | "helps"
  /** It passes without the lesson too, so there is nothing to teach. */
  | "passes_without"
  | "does_not_help";

/** What came of the two tries. `not_run`: what the model chose with the lesson, and nobody could allow, so it counts as chosen only (D47). */
export interface Tried {
  readonly outcome: Outcome;
  readonly not_run: readonly string[];
}

export async function tryLesson(
  test: LessonTest,
  given: { readonly before: Artifact | null; readonly after: Artifact; readonly about: string },
  replay: Replayer,
  signal: AbortSignal,
): Promise<Tried> {
  const { request } = test;
  const { before, after, about } = given;
  const order = { request, about };
  if (passes(test, await replay({ ...order, artifact: before }, signal)))
    return { outcome: "passes_without", not_run: [] };
  const done = await replay({ ...order, artifact: after }, signal);
  const unasked = done.acts.filter((act) => act.unasked === true).map((act) => act.target);
  return {
    outcome: passes(test, done) ? "helps" : "does_not_help",
    not_run: [...new Set(unasked)],
  };
}

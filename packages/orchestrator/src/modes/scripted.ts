/**
 * A script leads the work (plan §8.3: "A script holds the plan and the intermediate results"). It runs in the virtual machine of the tool
 * `code`, which has no file, no network and no process. All that it can do is to ask for agents and checks, and everything that these may do
 * is decided as always.
 *
 * What a call has given is on the board. After a crash the script runs again from its first line, and each call that has its result gets it
 * at once. So the work goes on from the last step that was finished.
 */
import { createHash } from "node:crypto";
import { canonicalJson, type JsonValue } from "@harness/protocol";
import type { Lead, Leading } from "@harness/runtime";
import { TaskOver } from "@harness/runtime";
import { runInSandbox, type ScriptTool, visible } from "@harness/tools";
import type { Board } from "../board/board.ts";
import { behindOf, type Card } from "../board/card.ts";
import { cardOn, hasEnded, isStuck } from "../board/state.ts";
import type { Crew } from "../crew/crew.ts";
import { summaryText } from "../crew/words.ts";
import { OrchestratorError } from "../errors.ts";
import type { RunCommand } from "../lead/judge.ts";
import { Steps } from "../lead/steps.ts";
import { endOf } from "../text.ts";
import { crewFor, mustBeKnown, type ParallelOptions } from "./parallel.ts";
import { cardsOf } from "./split.ts";

export interface ScriptedOptions extends Omit<ParallelOptions, "parts"> {
  readonly script: string;
}

/** A script that asks for more than this is caught in a loop. */
export const MOST_AGENTS = 500;
const MEMORY_BYTES = 64 << 20;
/** The time of the task ends it earlier. */
const A_LONG_TIME_MS = 24 * 24 * 60 * 60 * 1_000;
const MOST_LETTERS = 20_000;

export async function scripted(
  at: Leading,
  board: Board,
  options: ScriptedOptions,
): ReturnType<Lead> {
  const { script, note } = options;
  const crew = crewFor(at, board, options);
  const more = new AbortController();
  const broken = new AbortController();
  // The crew works beside the script. When the task is over, the script is over too.
  const working = crew.work(more.signal).catch((error: unknown) => broken.abort(error));
  const stop = AbortSignal.any([at.signal, broken.signal]);
  const tools = toolsFor({ ...options, at, board, crew, stop, inLine: line() });
  const limits = { timeoutMs: A_LONG_TIME_MS, memoryBytes: MEMORY_BYTES };
  let result: Awaited<ReturnType<typeof runInSandbox>>;
  try {
    result = await runInSandbox(script, tools, limits, stop);
    // A call that the script has not waited for goes on to its end: what it has begun is work like any other.
    if (!stop.aborted)
      await board.until(
        (now) => (now.cards.every((one) => hasEnded(one) || isStuck(now, one.card.id)) ? 1 : null),
        stop,
      );
  } catch (error) {
    if (!stop.aborted) broken.abort(error);
    throw stop.reason;
  } finally {
    more.abort();
    await working;
  }
  if (stop.aborted) throw stop.reason;
  mustBeKnown(board);
  if (!result.ok) {
    note(`the script has stopped: ${visible(result.error.stack ?? result.error.message)}`);
    throw new TaskOver("failed", "script_failed");
  }
  const { value } = result;
  const said =
    value === undefined || value === null
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value, null, 2);
  const text = said.trim() === "" ? summaryText(board.state) : endOf(said, MOST_LETTERS);
  return { text: text === "" ? "The script has ended." : text, isSaid: false };
}

interface Around extends ScriptedOptions {
  readonly at: Leading;
  readonly board: Board;
  readonly crew: Crew;
  readonly stop: AbortSignal;
  /** One new agent after the other: each one has to see who is there before it, and the record takes its time. */
  readonly inLine: <T>(work: () => Promise<T>) => Promise<T>;
}

function line(): Around["inLine"] {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const mine = last.then(work);
    last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  };
}

function toolsFor(around: Around): ScriptTool[] {
  const { board, crew, command, note, hands, stop } = around;
  const steps = new Steps({ board, hands, signal: stop });
  const times = new Map<string, number>();
  /** The same for the same call in every run of the script: its name, its values, and which one of several like it this is. */
  const keyOf = (name: string, values: unknown): string => {
    const digest = createHash("sha256")
      .update(canonicalJson([name, values ?? null] as JsonValue))
      .digest("hex")
      .slice(0, 16);
    const time = (times.get(digest) ?? 0) + 1;
    times.set(digest, time);
    return `${digest}-${time}`;
  };
  return [
    {
      name: "agent",
      description:
        "agent({task, scope?, done?, title?}) gives a task to an agent and answers {ok, text, files} when its work was taken or given up. scope lists the files and folders that it may change; without it the agent only reads. done lists commands that have to pass. Call several without await in between to let them work at the same time.",
      execute: (values) => agent(around, keyOf("agent", values), values),
    },
    {
      name: "check",
      description:
        "check(command) runs a command in the project with everything that was taken so far, and answers {ok, text}.",
      execute: async (values) => {
        const line = typeof values === "string" ? values : textOf(values, "command");
        const key = keyOf("check", line);
        const { ok, text } = await steps.take(key, () =>
          crew.inStage(() => checked(command, line, stop)),
        );
        return { ok, text };
      },
    },
    {
      name: "say",
      description: "say(text) shows a line to the person.",
      execute: async (values) => {
        note(visible(typeof values === "string" ? values : textOf(values, "text")));
      },
    },
  ];
}

async function checked(command: RunCommand, line: string, stop: AbortSignal) {
  const { outcome, detail } = await command(line, stop);
  return { ok: outcome === "passed", text: detail, session_id: null };
}

async function agent(
  around: Around,
  key: string,
  values: unknown,
): Promise<{ ok: boolean; text: string; files: readonly string[] }> {
  const { board, stage, stop, inLine } = around;
  const id = `s-${key}`;
  await inLine(() => cardFor(around, id, values));
  const { state, answer, why, commit } = await board.until((now) => {
    const one = cardOn(now, id);
    return hasEnded(one) ? one : null;
  }, stop);
  const ok = state === "accepted";
  // The board has only the first names of many. The commit has all of them, and it stands on what was accepted before.
  const files = ok && commit !== null ? await stage.filesOf(commit, `${commit}^`) : [];
  return { ok, text: ok ? answer : (why ?? ""), files };
}

/** Puts the agent on the board, when no earlier run of the script has done it. */
async function cardFor({ contract, board }: Around, id: string, values: unknown): Promise<void> {
  if (board.state.cards.some(({ card }) => card.id === id)) return;
  if (board.state.cards.length >= MOST_AGENTS)
    throw new OrchestratorError("ERR_SCRIPT", `a script has at most ${MOST_AGENTS} agents`);
  const { task, scope, done, title } = asked(values);
  const [found] = await cardsOf([{ id, goal: task, scope, done }], contract);
  if (found === undefined) throw new TypeError("no part was made");
  const open = board.state.cards.filter((one) => !hasEnded(one)).map(({ card }) => card);
  const card: Card = {
    ...found,
    ...(typeof title === "string" && title.trim() !== "" ? { title: visible(title) } : {}),
    behind: behindOf(found, open),
  };
  await board.write({ change: "card", card });
}

function asked(values: unknown): Record<string, unknown> {
  if (typeof values === "string") return { task: values };
  const { task } = (values ?? {}) as { task?: unknown };
  if (typeof task === "string" && task.trim() !== "") return values as Record<string, unknown>;
  throw new OrchestratorError("ERR_SCRIPT", 'agent needs a task: agent({task: "what to do"})');
}

function textOf(values: unknown, name: string): string {
  const value = (values as Record<string, unknown> | null)?.[name];
  if (typeof value === "string" && value.trim() !== "") return value;
  throw new OrchestratorError("ERR_SCRIPT", `${name} is a text`);
}

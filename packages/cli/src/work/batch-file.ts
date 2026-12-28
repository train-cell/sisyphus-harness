/** The tasks of `run --batch FILE`: one in each line, in plain words or as a JSON object that says more about it. */
import { createHash } from "node:crypto";
import { UsageError } from "../errors.ts";

export interface BatchTask {
  /** From 1, in the order of the file. */
  readonly number: number;
  /** Where it stands in the file, from 1. */
  readonly line: number;
  readonly goal: string;
  readonly mode?: string;
  readonly checks?: readonly string[];
  /** A folder, counted from the project of the command. */
  readonly project?: string;
  /** `PROVIDER/MODEL`. */
  readonly model?: string;
  /** Made of the words alone. So a file can grow, and what was done before is not done again. */
  readonly key: string;
}

const MOST_TASKS = 500;
const KEYS: readonly string[] = ["goal", "mode", "checks", "project", "model"];
type Said = Pick<BatchTask, "goal" | "mode" | "checks" | "project" | "model">;

/** Everything is read before the first task begins: a mistake in the last line is no surprise after hours. */
export function tasksIn(text: string): readonly BatchTask[] {
  const seen = new Map<string, number>();
  const tasks: BatchTask[] = [];
  for (const [index, row] of text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .entries()) {
    const words = row.trim();
    if (words === "") continue;
    const line = index + 1;
    const said: Said = words.startsWith("{") ? objectIn(words, line) : { goal: words };
    if (said.goal === "-") throw wrong(line, "a goal cannot come from a pipe here");
    const { goal, mode, checks, project, model } = said;
    const place =
      project === undefined && model === undefined ? [] : [project ?? null, model ?? null];
    const name = createHash("sha256")
      .update(JSON.stringify([goal, mode ?? null, checks ?? null, ...place]))
      .digest("hex")
      .slice(0, 24);
    // Two lines with the same words are two tasks.
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    tasks.push({ number: tasks.length + 1, line, ...said, key: `${name}-${nth}` });
  }
  if (tasks.length === 0) throw new UsageError("this file has no task. Write one in each line");
  if (tasks.length > MOST_TASKS)
    throw new UsageError(
      `a file has at most ${MOST_TASKS} tasks, and this one has ${tasks.length}`,
    );
  return tasks;
}

const wrong = (line: number, why: string): UsageError => new UsageError(`line ${line}: ${why}`);

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function objectIn(words: string, line: number): Said {
  let value: Readonly<Record<string, unknown>>;
  try {
    value = JSON.parse(words);
  } catch {
    throw wrong(line, "it begins like JSON, and it is no whole JSON object");
  }
  const unknown = Object.keys(value).find((key) => !KEYS.includes(key));
  if (unknown !== undefined)
    throw wrong(line, `a task has ${KEYS.join(", ")}, and not "${unknown}"`);
  const { goal, mode, checks, project, model } = value;
  if (!isText(goal)) throw wrong(line, "goal is missing: say what you want");
  if (mode !== undefined && !isText(mode)) throw wrong(line, "mode is a word");
  if (project !== undefined && !isText(project)) throw wrong(line, "project is a folder");
  if (model !== undefined && !isText(model)) throw wrong(line, "model is a name, PROVIDER/MODEL");
  const isList = Array.isArray(checks) && checks.length > 0 && checks.every(isText);
  if (checks !== undefined && !isList) throw wrong(line, "checks is a list of commands");
  return {
    goal: goal.trim(),
    ...(mode === undefined ? {} : { mode }),
    ...(checks === undefined ? {} : { checks: checks as readonly string[] }),
    ...(project === undefined ? {} : { project }),
    ...(model === undefined ? {} : { model }),
  };
}

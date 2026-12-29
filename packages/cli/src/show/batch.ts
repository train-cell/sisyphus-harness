/** What `run --batch` says: a line for each task as soon as it has its end, and a table of all of them at the end. */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import { isDone } from "../undone.ts";
import { NO_PRICE } from "./costs.ts";
import { count, duration, fit, type Look, table } from "./look.ts";

/** One task with its last run, or with none when it has not begun. */
export interface TaskTold {
  readonly number: number;
  readonly goal: string;
  readonly run_id: string | null;
  /** The state of its run, or `left` when it still has to be done. */
  readonly state: string;
  readonly reason: string | null;
  readonly exit_code: number | null;
  readonly tokens: number | null;
  readonly cost_usd: number | null;
  readonly ms: number | null;
  /** Its result was there before this command began. */
  readonly before: boolean;
}

export const LEFT = "left";

/** Tokens that nobody has billed are work of a model on this computer, and that has no price. */
function costText({ cost_usd: usd, tokens }: TaskTold): string {
  if (usd === null) return "?";
  return usd === 0 && tokens !== null && tokens > 0 ? NO_PRICE : `$${usd.toFixed(4)}`;
}

const isGoodEnd = ({ state, reason }: TaskTold): boolean => isDone({ state, state_reason: reason });

const stateText = ({ state, reason }: TaskTold): string =>
  reason === null ? state.replaceAll("_", " ") : reason.replaceAll("_", " ");

export function taskLine(task: TaskTold, all: number, { width, good, bad }: Look): string {
  const isGood = isGoodEnd(task);
  const parts = [
    stateText(task),
    ...(task.tokens === null ? [] : [count(task.tokens, "token")]),
    ...(task.ms === null ? [] : [duration(task.ms)]),
    ...(task.run_id === null ? [] : [`run ${shortId({ run_id: task.run_id })}`]),
  ];
  const line = `${isGood ? "✓" : "✗"} [${task.number}/${all}] ${parts.join(" · ")}`;
  return (isGood ? good : bad)(fit(line, width));
}

export function batchTable(tasks: readonly TaskTold[], look: Look): string {
  const rows = tasks.map((task) => [
    String(task.number),
    stateText(task),
    task.tokens === null ? "" : task.tokens.toLocaleString("en-US"),
    task.run_id === null ? "" : costText(task),
    task.run_id === null ? "" : shortId({ run_id: task.run_id }),
    oneLine(task.goal, 200),
  ]);
  return table([["#", "result", "tokens", "cost", "run", "task"], ...rows], look.width);
}

/** The line below the table. */
export function sumText(tasks: readonly TaskTold[]): string {
  const having = (is: (task: TaskTold) => boolean) => tasks.filter(is).length;
  const succeeded = having(isGoodEnd);
  const left = having(({ state }) => state === LEFT);
  const other = tasks.length - succeeded - left;
  return [
    `${count(tasks.length, "task")}: ${succeeded} succeeded`,
    ...(other === 0 ? [] : [`${other} did not`]),
    ...(left === 0 ? [] : [`${left} left to do`]),
  ].join(", ");
}

/** How the rest is done, for whoever sees that something is left. */
export const goesOnText = (file: string): string =>
  `The same command goes on with the rest, and does nothing twice: ${BRAND.command} run --batch ${/^[\w./~-]+$/.test(file) ? file : `"${file}"`}`;

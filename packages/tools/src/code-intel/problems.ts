/** What a language server complains about, and which of it an edit has caused (plan §7.1 step 6). */
import { oneLine } from "../text.ts";
import type { LineMap, Lines } from "./line-map.ts";

export interface Problem {
  /** In the project. */
  readonly path: string;
  /** From 1, both. */
  readonly line: number;
  readonly column: number;
  readonly severity: "error" | "warning";
  /** Who says it, and the number that they give it. */
  readonly source: string;
  readonly code: string;
  readonly message: string;
}

/**
 * The problems that were not there before. One that was there is known by its words and its place, and the map says where the
 * lines went. In a line that was changed the words are enough, but only there: the edit has not made that problem, it has only kept it.
 */
export function newProblems(
  before: readonly Problem[],
  after: readonly Problem[],
  mapOf: (path: string) => LineMap,
): Problem[] {
  const words = ({ path, severity, source, code, message }: Problem) =>
    JSON.stringify([path, severity, source, code, message]);
  const old = new Map<string, Lines[]>();
  for (const problem of before) {
    const places = old.get(words(problem)) ?? [];
    places.push(mapOf(problem.path)(problem.line));
    old.set(words(problem), places);
  }
  const take = (problem: Problem, fits: (lines: Lines) => boolean): boolean => {
    const places = old.get(words(problem)) ?? [];
    const at = places.findIndex(fits);
    if (at >= 0) places.splice(at, 1);
    return at >= 0;
  };
  // First those at their old place, so that none of them is used up for one in a changed line.
  const moved = after.filter(
    ({ line, ...rest }) => !take({ line, ...rest }, (at) => at.isSame && at.first === line),
  );
  return moved.filter(
    ({ line, ...rest }) => !take({ line, ...rest }, (at) => at.first <= line && line <= at.last),
  );
}

const MOST_SHOWN = 10;
const MOST_CHARACTERS = 300;

/** For the model: the errors first, and never more than a few lines. */
export function described(problems: readonly Problem[]): string | null {
  if (problems.length === 0) return null;
  const errors = problems.filter(({ severity }) => severity === "error");
  const sorted = [...errors, ...problems.filter(({ severity }) => severity !== "error")];
  const lines = sorted.slice(0, MOST_SHOWN).map((problem) => {
    const { path, line, column, severity, source, code, message } = problem;
    const who = [source, code].filter((part) => part !== "").join(" ");
    const name = who === "" ? "" : ` [${who}]`;
    return `${path}:${line}:${column} ${severity}${name}: ${oneLine(message, MOST_CHARACTERS)}`;
  });
  const more = sorted.length - lines.length;
  const rest = more > 0 ? [`[and ${more} more]`] : [];
  return ["New problems after this change:", ...lines, ...rest].join("\n");
}

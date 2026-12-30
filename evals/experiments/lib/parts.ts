/**
 * The work of an arm of E5 (plan §11.6): the same pieces for one agent, for two or for four. The program does the parts by itself. The arm
 * says how many there are, and at the end it takes the branch over with git, as the person would.
 */
import { spawnSync } from "node:child_process";
import { ExperimentError } from "./errors.ts";

/** A piece of work: `PATH: WHAT`. */
interface Piece {
  readonly path: string;
  readonly what: string;
}

function pieceOf(text: string): Piece {
  const [path = "", ...what] = text.split(": ");
  if (path === "" || what.length === 0)
    throw new ExperimentError("ERR_SETTINGS_INVALID", `"${text}" is no PATH: WHAT`);
  return { path, what: what.join(": ") };
}

/** The words for the command `run`. Neighbours stay together, so everybody gets the same share of the same list. */
export function wordsFor(pieces: readonly string[], workers: number): readonly string[] {
  if (workers === 1) return ["--single"];
  if (pieces.length === 0 || pieces.length % workers !== 0)
    throw new ExperimentError(
      "ERR_SETTINGS_INVALID",
      `${pieces.length} pieces are not the same work for each of ${workers} agents`,
    );
  const share = pieces.length / workers;
  return Array.from({ length: workers }, (_, at) => {
    const mine = pieces.slice(at * share, (at + 1) * share).map(pieceOf);
    const paths = [...new Set(mine.map(({ path }) => path))].join(", ");
    return ["--part", `${paths}: ${mine.map(({ what }) => what).join("; ")}`];
  }).flat();
}

/** Takes the branch of the task into the project, as it is written in the guide. Returns how many files did not fit together. */
export function takeOver(work: string, env: NodeJS.ProcessEnv, branch: string): number {
  const git = (...words: string[]) =>
    spawnSync("git", ["-C", work, ...AUTHOR, ...words], { env, encoding: "utf8" });
  const merged = git("merge", "--quiet", "--no-edit", branch);
  if (merged.status === 0) return 0;
  const listed = git("diff", "--name-only", "--diff-filter=U").stdout.split("\n");
  const open = listed.filter((name) => name !== "").length;
  git("merge", "--abort");
  if (open > 0) return open;
  const why = merged.stderr.trim().split("\n")[0];
  throw new ExperimentError("ERR_PRODUCT", `${branch} could not be taken over: ${why}`);
}

/** Whether anything was accepted. A model that got no part right leaves no branch. */
export const hasBranch = (work: string, env: NodeJS.ProcessEnv, branch: string): boolean =>
  spawnSync("git", ["-C", work, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
    env,
  }).status === 0;

const AUTHOR = ["-c", "user.name=owner", "-c", "user.email=owner@example.com"];

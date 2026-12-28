/**
 * The report of a problem (plan §15): the support bundle, and with it the shape of one run and the codes of the last errors. It is one text file
 * on this computer. Nothing here sends anything.
 */
import { join } from "node:path";
import type { Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { findRun } from "../runs.ts";
import { storyOf } from "../work/story.ts";
import { type Bundle, bundleOf } from "./bundle.ts";
import { factsOf } from "./bundle-facts.ts";
import { type CodeSeen, codesOf, type Shape, shapeOf } from "./shape.ts";

/** So many of the last runs that failed are read for their codes. */
const READ = 5;

/** What is inside, for whoever gets the file and for whoever decides whether they may. */
const CONTENTS = {
  versions: "the version of the program and of Node",
  system: "the kind of this computer: its system, its processors and its memory",
  app_folder: "where the program keeps its data, below the home folder",
  checks: "each line of doctor: its name and whether it is well",
  settings: "how many models and providers are set up, and no name or address of them",
  failed_runs: "the last runs that did not succeed: when, how long and the code of the reason",
  last_errors: "the codes of what went wrong in them, and how often",
  run: "the shape of one run: its turns, tokens, tools and codes, without any word of it",
} as const;

export interface ReportAsk {
  readonly env: Invocation["io"]["env"];
  readonly kernel: Invocation["kernel"];
  readonly signal: AbortSignal;
  readonly asksServers: boolean;
  /** An ID, the beginning of one, or `last`. Nothing: the last one, if there is any. */
  readonly run: string | undefined;
}

export async function reportOf({ run: typed, ...around }: ReportAsk): Promise<Bundle> {
  const facts = await factsOf(around);
  const { shape, errors } = await runsOf(around.kernel, typed);
  return bundleOf(facts, { contents: CONTENTS, last_errors: errors, run: shape });
}

async function runsOf(
  kernel: Invocation["kernel"],
  typed: string | undefined,
): Promise<{ readonly shape: Shape | null; readonly errors: readonly CodeSeen[] }> {
  const system = await kernel.system();
  const run_id = await findRun(system, typed ?? "last").catch((error: unknown) => {
    // Without any run there is still something to report. A name that is wrong is said.
    if (typed === undefined && error instanceof UsageError) return null;
    throw error;
  });
  const { runs } = await system.call("run.list", { limit: 200 });
  const failed = runs
    .filter(({ state }) => state === "failed" || state === "budget_exhausted")
    .slice(0, READ);
  const read = [];
  for (const { run_id: id, state_reason } of failed) {
    // intentionally ignored: the first events of an old run can be gone, and then its reason alone is counted
    const story = await storyOf(system, id).catch(() => null);
    read.push({ reason: state_reason, story: story ?? { turns: [] } });
  }
  const errors = codesOf(read);
  if (run_id === null) return { shape: null, errors };
  const run = await system.call("run.get", { run_id });
  return { shape: shapeOf(run, await storyOf(system, run_id)), errors };
}

/** Where a report goes when nobody names a file: beside the data of the program and not in the project, where it could be committed. */
export function reportFile(appHome: string, now: Date): string {
  const two = (value: number, letters = 2) => String(value).padStart(letters, "0");
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}-${two(now.getMilliseconds(), 3)}`;
  return join(appHome, "reports", `report-${day}-${time}.json`);
}

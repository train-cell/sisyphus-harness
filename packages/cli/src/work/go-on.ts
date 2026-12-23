/** Where a run is worked on: at this terminal, or in the background. `run` and `resume` share it. */
import { BRAND } from "@harness/protocol";
import { type Given, numberOf } from "../arguments.ts";
import type { Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { attend } from "./attend.ts";
import type { Job } from "./begin.ts";
import { giveAway } from "./detach.ts";

const MINUTE = 60_000;
/** A detached run waits this long for an answer from another terminal. */
const DETACHED_MINUTES = 60;
const MOST_MINUTES = 7 * 24 * 60;

export const WORKING_OPTIONS = {
  detach: { type: "boolean", short: "d" },
  "wait-minutes": { type: "string" },
} as const;

export const WORKING_HELP = `  -d, --detach        work in the background. Come back with: ${BRAND.command} watch RUN
  --wait-minutes N    how long a question waits for ${BRAND.command} approve when nobody is at this terminal (0, with --detach ${DETACHED_MINUTES})`;

export function patienceOf(given: Given, isDetached: boolean): number {
  const minutes = numberOf(given, "wait-minutes") ?? (isDetached ? DETACHED_MINUTES : 0);
  if (minutes > MOST_MINUTES) throw new UsageError(`--wait-minutes is at most ${MOST_MINUTES}`);
  return minutes * MINUTE;
}

export async function goOn(
  invocation: Invocation,
  job: Job,
  isDetached: boolean,
): Promise<ExitCode> {
  if (!isDetached) return attend(invocation, job);
  const { io, output, kernel, look } = invocation;
  const { run_id, session_id } = job.grant.run;
  const { log } = await giveAway(job, kernel.appHome, { ...io.env });
  const id = shortId({ run_id });
  output.result({ run_id, session_id, log }, () =>
    [
      look.good(`✓ ${id} works in the background`),
      look.quiet(`  watch it: ${BRAND.command} watch ${id}`),
      look.quiet(`  stop it:  ${BRAND.command} cancel ${id}`),
    ].join("\n"),
  );
  return EXIT.success;
}

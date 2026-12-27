/**
 * A run is there before the program that works on it. When a program in the background fails before its first step, nobody works on the run any
 * more and nobody sits there who reads why, so without an end it would stay `accepted` for ever. At a terminal the person reads the reason, and
 * `resume` goes on with the run.
 */
import { randomUUID } from "node:crypto";
import { KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import type { ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { whenGone } from "./again.ts";
import { attend } from "./attend.ts";
import type { Job } from "./begin.ts";

/** So long the program asks for a place at the kernel. It has nothing else to do, and a kernel that is full has room again soon. */
const PLACE_MS = 120_000;

/** Works on the run where nobody sits. A run that has not begun when this fails ends as `failed`; one that has begun is left for `resume`. */
export async function attendAlone(invocation: Invocation, job: Job): Promise<ExitCode> {
  const { kernel, output, look } = invocation;
  let { run_id } = job.grant.run;
  try {
    return await attend(invocation, job, (next) => {
      run_id = next;
    });
  } catch (error) {
    // Its own places go back first: the kernel may have refused this program because it is full.
    await kernel.close();
    const left = await endUnbegun(kernel.appHome, run_id).then(
      (hasEnded) => (hasEnded ? "It never began, so it has ended as failed" : null),
      (one: unknown) => `It is still open (${messageOf(one)})`,
    );
    if (left !== null) output.note(look.warn(`! run ${shortId({ run_id })}: ${left}`));
    throw error;
  }
}

/** Says whether this has ended the run. */
async function endUnbegun(appHome: string, run_id: string): Promise<boolean> {
  const system = await KernelClient.connect({ appHome, as: "system", deadlineMs: PLACE_MS });
  try {
    const { state } = await system.call("run.get", { run_id });
    if (state !== "accepted") return false;
    const close = () => system.call("run.close", { run_id, command_id: randomUUID() });
    // The kernel waits some seconds for a worker that is gone, because it could come back.
    await whenGone("ERR_WORKER_ALIVE", close, new AbortController().signal);
    return true;
  } finally {
    system.close();
  }
}

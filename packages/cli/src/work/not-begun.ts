/**
 * A run is there before the program that works on it. When a program in the background fails before its first step, nobody works on the run any
 * more and nobody sits there who reads why, so without an end it would stay `accepted` for ever. Where somebody waits for the run, they read the
 * reason and hear that the run is still open, and `resume` goes on with it.
 */
import { randomUUID } from "node:crypto";
import { BRAND, KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import type { ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { whenGone } from "./again.ts";
import { attend } from "./attend.ts";
import type { Job } from "./begin.ts";

type Run = Job["grant"]["run"];

/** So long the program asks for a place at the kernel. It has nothing else to do, and a kernel that is full has room again soon. */
const PLACE_MS = 120_000;

/** Works on the run where nobody sits. A run that has not begun when this fails ends as `failed`; one that has begun is left for `resume`. */
export async function attendAlone(invocation: Invocation, job: Job): Promise<ExitCode> {
  const { kernel, output, look } = invocation;
  let { run } = job.grant;
  try {
    return await attend(invocation, job, (next) => {
      run = next;
    });
  } catch (error) {
    // Its own places go back first: the kernel may have refused this program because it is full.
    await kernel.close();
    const left = await endUnbegun(kernel.appHome, run).then(
      (hasEnded) => (hasEnded ? "It never began, so it has ended as failed" : null),
      (one: unknown) => `It is still open (${messageOf(one)})`,
    );
    if (left !== null) output.note(look.warn(`! run ${shortId(run)}: ${left}`));
    throw error;
  }
}

/** Works on the run where somebody waits for its end. A run that has not begun when this fails stays, and they hear what can be done with it. */
export async function attendHere(
  surface: Parameters<typeof attend>[0],
  job: Job,
): Promise<ExitCode> {
  const { kernel, output, look } = surface;
  let { run } = job.grant;
  try {
    return await attend(surface, job, (next) => {
      run = next;
    });
  } catch (error) {
    const { run_id } = run;
    const now = await kernel
      .system()
      .then((system) => system.call("run.get", { run_id }))
      .catch(() => null); // intentionally ignored: nobody can say it, and what went wrong first is told
    if (now?.state === "accepted") {
      const [id, own] = [shortId({ run_id }), BRAND.command];
      const ways = `Go on with it: ${own} resume ${id}. Or end it: ${own} cancel ${id}`;
      output.note(look.warn(`! run ${id} has not begun and is still open. ${ways}`));
    }
    throw error;
  }
}

/** Says whether this has ended the run. */
async function endUnbegun(appHome: string, { run_id, lease_epoch }: Run): Promise<boolean> {
  const system = await KernelClient.connect({ appHome, as: "system", deadlineMs: PLACE_MS });
  try {
    const close = async (): Promise<boolean> => {
      // Looked at each time: while this program waited, somebody can have gone on with the run (`resume`), and then it is theirs.
      const now = await system.call("run.get", { run_id });
      if (now.state !== "accepted" || now.lease_epoch !== lease_epoch) return false;
      await system.call("run.close", { run_id, command_id: randomUUID() });
      return true;
    };
    // The kernel waits some seconds for a worker that is gone, because it could come back.
    return await whenGone("ERR_WORKER_ALIVE", close, new AbortController().signal);
  } finally {
    system.close();
  }
}

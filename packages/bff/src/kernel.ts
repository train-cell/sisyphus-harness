/** Calls to the kernel with the connection of a session. A kernel that has gone is found or started again. */
import { type KernelClient, KernelError } from "@harness/protocol";
import { notFound } from "./errors.ts";
import { allows, type KernelLine, type Session } from "./sessions.ts";
import type { Run } from "./wire.ts";

const LOST = new Set([
  "ERR_KERNEL_NOT_RUNNING",
  "ERR_CONNECT",
  "ERR_CONNECTION_LOST",
  "ERR_CLOSED",
]);

export const isLost = (error: unknown): boolean =>
  error instanceof KernelError && LOST.has(error.code);

type Call<T> = (client: KernelClient) => Promise<T>;

/** A call that only reads. When the kernel has gone, it is made once more over a new connection. */
export const read = <T>(line: KernelLine, call: Call<T>): Promise<T> => again(line, call, isLost);

/** A call that changes something. It is made once more only when it surely never reached the kernel. */
export const change = <T>(line: KernelLine, call: Call<T>): Promise<T> =>
  again(line, call, (error) => isLost(error) && (error as KernelError).outcome === "not_sent");

async function again<T>(
  line: KernelLine,
  call: Call<T>,
  mayRepeat: (error: unknown) => boolean,
): Promise<T> {
  const client = await line.client();
  try {
    return await call(client);
  } catch (error) {
    if (!mayRepeat(error)) throw error;
    await line.drop(client);
    return call(await line.client());
  }
}

/** A run that this session may see. For every other one the answer is the same as for a run that does not exist. */
export async function runFor(session: Session, runId: string): Promise<Run> {
  const run_id = idOf(runId);
  const run = await read(session.kernel, (kernel) => kernel.call("run.get", { run_id }));
  if (!allows(session.grant, run.project_id)) throw notFound();
  return run;
}

/** As the kernel knows IDs. Others are asked for nowhere. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export function idOf(text: string): string {
  if (!ID.test(text)) throw notFound();
  return text;
}

export type { KernelClient };

/**
 * Begins a run for another surface of this program: the page in the browser, or a program that asks over the local API. It is `run --detach` of
 * a terminal, with the same checks before it and the same program that works on it, so no surface has rights of its own.
 */
import { PassThrough, Readable } from "node:stream";
import { readArguments } from "../arguments.ts";
import type { Assigned } from "../command.ts";
import { run } from "../commands/run.ts";
import { type Io, readAll } from "../io.ts";
import { KernelDoor } from "../kernel.ts";
import { Output } from "../output.ts";
import { lookOf } from "../show/look.ts";

const ANSWER_BYTES = 1 << 20;

export interface BegunRun {
  readonly run_id: string;
  readonly session_id: string;
}

/** `words` are options of `run`. When `io.interrupted` ends before the run works, it is cancelled. */
export async function askForRun(
  io: Pick<Io, "env" | "interrupted">,
  root: string,
  words: readonly string[],
  goal: string,
  assigned?: Assigned,
): Promise<BegunRun> {
  const given = readArguments(run, ["--detach", "--json", "--project", root, ...words, "-"]);
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const own: Io = {
    stdin: Readable.from([Buffer.from(goal)]),
    stdout,
    stderr: stderr.resume(),
    env: io.env,
    cwd: root,
    interrupted: io.interrupted,
  };
  const output = new Output("json", stdout, stderr, io.env.HOME);
  const kernel = new KernelDoor(io.env);
  try {
    await run.run({
      given,
      io: own,
      output,
      kernel,
      look: lookOf(own, true),
      ...(assigned === undefined ? {} : { assigned }),
    });
  } finally {
    await kernel.close();
    stdout.end();
  }
  const answer = await readAll({ ...own, stdin: stdout }, ANSWER_BYTES);
  const { run_id, session_id } = JSON.parse(answer?.toString("utf8") ?? "") as BegunRun;
  return { run_id, session_id };
}

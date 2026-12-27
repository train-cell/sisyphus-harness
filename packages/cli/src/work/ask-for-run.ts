/**
 * Begins a run for another surface of this program: the page in the browser, or a program that asks over the local API. It is `run --detach` of
 * a terminal, with the same checks before it and the same program that works on it, so no surface has rights of its own.
 */
import { PassThrough, Readable } from "node:stream";
import { readArguments } from "../arguments.ts";
import type { Assigned, Command } from "../command.ts";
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
  const all = ["--detach", "--json", "--project", root, ...words, "-"];
  const { run_id, session_id } = await askCommand<BegunRun>(io, root, run, all, goal, assigned);
  return { run_id, session_id };
}

/** One command with `--json` among its words, as if somebody had typed it in the folder. What it fails with is thrown. */
export async function askCommand<Answer>(
  io: Pick<Io, "env" | "interrupted">,
  folder: string,
  command: Command,
  words: readonly string[],
  input = "",
  assigned?: Assigned,
): Promise<Answer> {
  const given = readArguments(command, [...words]);
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const own: Io = {
    stdin: Readable.from([Buffer.from(input)]),
    stdout,
    stderr: stderr.resume(),
    env: io.env,
    cwd: folder,
    interrupted: io.interrupted,
  };
  const output = new Output("json", stdout, stderr, io.env.HOME);
  const kernel = new KernelDoor(io.env);
  try {
    await command.run({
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
  return JSON.parse(answer?.toString("utf8") ?? "") as Answer;
}

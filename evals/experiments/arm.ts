/**
 * One arm of an experiment (plan §11.6), for the Arena: `node evals/experiments/arm.ts EXPERIMENT ARM [--here FOLDER] [--prepared FOLDER]
 * [--parts FOLDER]`, with the words of the task on the standard input, in the work folder of an attempt. It starts a played model and a kernel
 * of its own, sets the program up as its owner would, and then runs the program itself. It knows neither the right answer nor the grader.
 *
 * Standard output is what the Arena reads: one line for each answer of the model with its counts, and the final text. The account of the
 * attempt is one line on the standard error, because a file in the work folder would be a change of the work.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Account, accountOf, runsOf } from "./lib/account.ts";
import { ExperimentError } from "./lib/errors.ts";
import { beginWith, openHome, switchOn } from "./lib/home.ts";
import { callsOf, setUp, startModels } from "./lib/models.ts";
import { recordingFor } from "./lib/recording.ts";
import { HERE, readSettings } from "./lib/settings.ts";
import { type Place, wayOf } from "./lib/ways.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

/** Ended in the reverse order, also when the attempt is stopped. */
const opened: (() => Promise<unknown>)[] = [];

async function main(words: readonly string[]): Promise<void> {
  const { experiment, arm, here, prepared, parts } = typed(words);
  const { env } = process;
  if (env.APP_HOME === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  const began = performance.now();
  const prompt = await allOf(process.stdin);
  const settings = readSettings(experiment, arm, here);
  const recording = recordingFor(join(settings.folder, "played"), prompt);
  const servers = await startModels(settings, recording, opened);
  if (prepared !== null) beginWith(prepared, env.APP_HOME);
  const home = await openHome(env.APP_HOME, env);
  opened.push(() => home.close());
  setUp(home, settings, servers);
  await switchOn(home, settings.arm.flags);
  const earlier = new Set(await runsOf(home.system));
  const place: Place = {
    ...{ settings, task: recording.task, prompt, home, servers, parts, opened },
    signal: interrupt.signal,
  };
  const done = await wayOf(settings.arm)(place, () => Math.round(performance.now() - began));
  const calls = callsOf(servers);
  const account = await accountOf(home.system, {
    ...{ experiment, arm, task: recording.task, earlier, calls },
    ...{ said: done, beginMs: done.beginMs },
  });
  // What is measured beside the task comes after its account, so that it is not a part of it.
  const ended = performance.now();
  const more = { ...done.more, ...(await done.after?.()) };
  await endAll({ ...account, more }, ended);
  if (done.answer === null) throw new ExperimentError("ERR_PRODUCT", done.why);
  if (account.unrecorded > 0)
    throw new ExperimentError(
      "ERR_RECORDING_GAP",
      `${account.unrecorded} requests came for which the recording of ${recording.task} has nothing`,
    );
  for (const { usage } of calls) if (usage !== null) print({ usage });
  print({ final_text: done.answer });
}

interface Typed {
  readonly experiment: string;
  readonly arm: string;
  /** The folder with the experiments. */
  readonly here: string;
  /** The home with which every attempt begins, or null for an empty one. */
  readonly prepared: string | null;
  /** The parts on trial, or null for the ones of the home. */
  readonly parts: string | null;
}

function typed(words: readonly string[]): Typed {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      here: { type: "string", default: HERE },
      prepared: { type: "string" },
      parts: { type: "string" },
    },
  });
  const [experiment, arm, ...rest] = positionals;
  if (experiment === undefined || arm === undefined || rest.length > 0)
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment and the arm");
  const { here, prepared = null, parts = null } = values;
  return { experiment, arm, here, prepared, parts };
}

/** Everything ends before the account is written, so its own time is in it too. */
async function endAll(account: Account, began: number): Promise<void> {
  await close();
  const end_ms = Math.round(performance.now() - began);
  process.stderr.write(`${JSON.stringify({ account: { ...account, end_ms } })}\n`);
}

async function close(): Promise<void> {
  for (const end of opened.splice(0).reverse()) await end();
}

async function allOf(stream: AsyncIterable<unknown>): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of stream) pieces.push(piece as Buffer);
  return Buffer.concat(pieces).toString("utf8");
}

const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

try {
  await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`arm: ${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
} finally {
  await close();
}

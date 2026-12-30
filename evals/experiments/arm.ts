/**
 * One arm of an experiment (plan §11.6), for the Arena: `node evals/experiments/arm.ts EXPERIMENT ARM [--here FOLDER] [--prepared FOLDER]
 * [--parts FOLDER] [--live FOLDER]`, with the words of the task on the standard input, in the work folder of an attempt. It starts a played
 * model and a kernel of its own, sets the program up as its owner would, and then runs the program itself. It knows neither the right answer nor
 * the grader. With `--live` no model is played: the models of the person work in their place, and all the rest is the same.
 *
 * Standard output is what the Arena reads: one line for each answer of the model with its counts, and the final text. The account of the
 * attempt is one line on the standard error, because a file in the work folder would be a change of the work. With `--live` one more line says
 * what counts against the budget, also when the attempt was stopped.
 */
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { envOfKernel } from "../arena/settings.ts";
import { accountOf, runsOf } from "./lib/account.ts";
import { ExperimentError } from "./lib/errors.ts";
import { beginWith, openHome, switchOn } from "./lib/home.ts";
import { askedLive, layIn, namedLive, readLive, since, usedIn } from "./lib/live.ts";
import { callsOf, type Servers, setUp, startModels } from "./lib/models.ts";
import { recordingFor } from "./lib/recording.ts";
import { HERE, readSettings } from "./lib/settings.ts";
import { type Done, type Place, wayOf } from "./lib/ways.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

/** Of an attempt with the models of the person. */
const NOBODY: Servers = new Map();
/** Ended in the reverse order, also when the attempt is stopped. */
const opened: (() => Promise<unknown>)[] = [];

async function main(words: readonly string[]): Promise<void> {
  const { experiment, arm, here, prepared, parts, liveFolder } = typed(words);
  const { env } = process;
  if (env.APP_HOME === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  const began = performance.now();
  const prompt = await allOf(process.stdin);
  const live = liveFolder === null ? null : readLive(liveFolder);
  const written = readSettings(experiment, arm, here);
  const settings = live === null ? written : namedLive(written, live);
  const recording = recordingFor(join(settings.folder, "played"), prompt);
  const servers = live === null ? await startModels(settings, recording, opened) : NOBODY;
  if (prepared !== null) beginWith(prepared, env.APP_HOME);
  if (live !== null) layIn(live, { path: env.APP_HOME });
  const home = await openHome(
    env.APP_HOME,
    live === null ? env : await envOfKernel(env.APP_HOME, env),
  );
  opened.push(() => home.close());
  if (live === null) setUp(home, settings, servers);
  else {
    const before = await usedIn(home.system, live);
    // Before the kernel ends, however the attempt ends: what it has used is used.
    opened.push(async () => {
      try {
        const used = since(before, await usedIn(home.system, live));
        process.stderr.write(`${JSON.stringify({ used })}\n`);
      } catch {
        // intentionally ignored: nobody knows it then, and the runner counts the most that an attempt can use
      }
    });
  }
  await switchOn(home, settings.arm.flags);
  const earlier = new Set(await runsOf(home.system));
  const slow =
    live === null
      ? null
      : AbortSignal.timeout(Math.max(0, Math.round(live.workMs - performance.now())));
  let isTooSlow = false;
  /** What was done until then counts. A person or the Arena that stops the attempt is something else. */
  const orTooSlow =
    <T>(instead: () => T) =>
    (error: unknown): T => {
      if (slow?.aborted !== true || interrupt.signal.aborted) throw error;
      isTooSlow = true;
      return instead();
    };
  const place: Place = {
    ...{ settings, task: recording.task, prompt, home, servers, live, parts, opened },
    signal: slow === null ? interrupt.signal : AbortSignal.any([interrupt.signal, slow]),
  };
  const sinceBegan = () => Math.round(performance.now() - began);
  const done = await wayOf(settings.arm)(place, sinceBegan).catch(
    orTooSlow(
      (): Done => ({
        ...{ exit: null, ms: sinceBegan(), beginMs: 0, more: {} },
        ...{ answer: null, why: "its time was over" },
      }),
    ),
  );
  const calls = callsOf(servers);
  const counted = await accountOf(home.system, {
    ...{ experiment, arm, task: recording.task, earlier, calls },
    ...{ said: done, beginMs: done.beginMs },
  });
  const own = (await runsOf(home.system)).filter((run) => !earlier.has(run));
  const asked = live === null ? null : await askedLive(home.system, own, live);
  const account = { ...counted, ...asked?.account };
  // What is measured beside the task comes after its account, so that it is not a part of it.
  const ended = performance.now();
  const more = { ...done.more, ...(await done.after?.().catch(orTooSlow(() => ({})))) };
  await endAll({ ...account, more }, ended);
  // The Arena says of every arm that its time was over, and it ends this one in a moment.
  if (isTooSlow) await untilEnded(interrupt.signal);
  if (done.answer === null) throw new ExperimentError("ERR_PRODUCT", done.why);
  if (account.unrecorded > 0)
    throw new ExperimentError(
      "ERR_RECORDING_GAP",
      `${account.unrecorded} requests came for which the recording of ${recording.task} has nothing`,
    );
  for (const { usage } of asked?.answers ?? calls) if (usage !== null) print({ usage });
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
  /** The folder with the models of the person, or null when they are played. */
  readonly liveFolder: string | null;
}

function typed(words: readonly string[]): Typed {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      here: { type: "string", default: HERE },
      prepared: { type: "string" },
      parts: { type: "string" },
      live: { type: "string" },
    },
  });
  const [experiment, arm, ...rest] = positionals;
  if (experiment === undefined || arm === undefined || rest.length > 0)
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment and the arm");
  const { here, prepared = null, parts = null, live: liveFolder = null } = values;
  return { experiment, arm, here, prepared, parts, liveFolder };
}

/** Everything ends before the account is written, so its own time is in it too. */
async function endAll(account: object, began: number): Promise<void> {
  await close();
  const end_ms = Math.round(performance.now() - began);
  process.stderr.write(`${JSON.stringify({ account: { ...account, end_ms } })}\n`);
}

const A_WHILE_MS = 1000;

async function untilEnded(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) await sleep(A_WHILE_MS);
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

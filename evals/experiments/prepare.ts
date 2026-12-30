/**
 * Makes the home with which every attempt of an experiment begins: `node evals/experiments/prepare.ts EXPERIMENT FOLDER --base SHORT [--here FOLDER]`.
 * FOLDER/home is new, and SHORT is a folder with a short name for the address of the kernel. The last line of the output says what it has cost.
 * With `--live FOLDER --only N` a model of the person does one of the tasks, the home stays as the ones before have left it, and the line on the
 * standard error says what counts against the budget.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { envOfKernel } from "../arena/settings.ts";
import { ExperimentError } from "./lib/errors.ts";
import { openHome } from "./lib/home.ts";
import { layIn, readLive, since, usedIn } from "./lib/live.ts";
import { HERE, readShared } from "./lib/settings.ts";
import { readWarmUp, warmUp } from "./lib/warm-up.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

async function main(words: readonly string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      ...{ here: { type: "string", default: HERE }, base: { type: "string" } },
      ...{ live: { type: "string" }, only: { type: "string" } },
    },
  });
  const [experiment, folder, ...rest] = positionals;
  if (
    experiment === undefined ||
    folder === undefined ||
    values.base === undefined ||
    (values.live === undefined) !== (values.only === undefined) ||
    rest.length > 0
  )
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment, a folder and --base");
  const [settings] = readShared(experiment, values.here);
  const patterns = readWarmUp(join(settings.folder, "warm-up.json"));
  const long = join(folder, "home");
  mkdirSync(long, { recursive: true, mode: 0o700 });
  const live = values.live === undefined ? null : readLive(values.live);
  const { env } = process;
  if (live !== null) layIn(live, { path: long });
  const home = await openHome(
    long,
    live === null ? env : await envOfKernel(long, env),
    values.base,
  );
  try {
    const before = live === null ? null : await usedIn(home.system, live);
    try {
      const account = await warmUp(
        patterns,
        {
          ...{ home, settings, work: join(folder, "work"), env, signal: interrupt.signal },
          ...(live === null ? {} : { live }),
        },
        values.only === undefined ? null : Number(values.only),
      );
      process.stdout.write(`${JSON.stringify({ warm_up: account })}\n`);
    } finally {
      if (live !== null && before !== null) {
        const used = since(before, await usedIn(home.system, live));
        process.stderr.write(`${JSON.stringify({ used })}\n`);
      }
    }
  } finally {
    await home.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`prepare: ${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
}

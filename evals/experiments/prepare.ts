/**
 * Makes the home with which every attempt of an experiment begins: `node evals/experiments/prepare.ts EXPERIMENT FOLDER --base SHORT [--here FOLDER]`.
 * FOLDER/home is new, and SHORT is a folder with a short name for the address of the kernel. The last line of the output says what it has cost.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ExperimentError } from "./lib/errors.ts";
import { openHome } from "./lib/home.ts";
import { HERE, readShared } from "./lib/settings.ts";
import { readWarmUp, warmUp } from "./lib/warm-up.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

async function main(words: readonly string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: { here: { type: "string", default: HERE }, base: { type: "string" } },
  });
  const [experiment, folder, ...rest] = positionals;
  if (
    experiment === undefined ||
    folder === undefined ||
    values.base === undefined ||
    rest.length > 0
  )
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment, a folder and --base");
  const [settings] = readShared(experiment, values.here);
  const patterns = readWarmUp(join(settings.folder, "warm-up.json"));
  const long = join(folder, "home");
  mkdirSync(long, { recursive: true, mode: 0o700 });
  const home = await openHome(long, process.env, values.base);
  try {
    const account = await warmUp(patterns, {
      ...{ home, settings, work: join(folder, "work"), env: process.env },
      signal: interrupt.signal,
    });
    process.stdout.write(`${JSON.stringify({ warm_up: account })}\n`);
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

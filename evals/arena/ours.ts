/**
 * This harness itself as an arm of the Arena, with a real model (plan §11.1, H12): `node evals/arena/ours.ts work|check [--local] [--all-off]
 * --model ID`, or only `program`. The Arena starts it in the work folder of an attempt, with the settings of the arm in the home of the attempt
 * already.
 *
 * `work` starts a kernel of its own, sets the switches as an owner does, gives the words on its standard input to the command `run`, and passes
 * on what that prints. The kernel ends with it, so nothing works on after the attempt. `check` asks no model: before the first attempt it says
 * what is missing, and which program would work. `program` says only that, without a kernel, before each attempt: it has to be the same one.
 */
import { parseArgs } from "node:util";
import { ExperimentError } from "../experiments/lib/errors.ts";
import { type Home, openHome } from "../experiments/lib/home.ts";
import { runCommand } from "../experiments/lib/product.ts";
import { digestOfProgram } from "./program.ts";
import { type ArmFile, envOfKernel, mustWork, readSwitches, setSwitches } from "./settings.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

interface Typed {
  readonly task: "work" | "check";
  readonly arm: ArmFile;
  readonly allOff: boolean;
}

/** `accept-edits`: the work has to stand in the folder that is judged, and nobody is there to ask. */
const WORDS = ["run", "-", "--json", "--mode", "accept-edits", "--no-servers"];

function typed(words: readonly string[]): Typed {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      model: { type: "string" },
      local: { type: "boolean", default: false },
      "all-off": { type: "boolean", default: false },
    },
  });
  const [task, ...rest] = positionals;
  const { model, local: isLocal, "all-off": allOff } = values;
  if ((task !== "work" && task !== "check") || rest.length > 0 || model === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "say work or check, and the model");
  return { task, arm: { model, isLocal }, allOff };
}

async function sayProgram(): Promise<void> {
  const said = { program_sha256: await digestOfProgram(process.env) };
  process.stdout.write(`${JSON.stringify(said)}\n`);
}

async function main(words: readonly string[]): Promise<number> {
  if (words.join(" ") === "program") {
    await sayProgram();
    return 0;
  }
  const { task, arm, allOff } = typed(words);
  const { env } = process;
  const appHome = env.APP_HOME;
  if (appHome === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  const switches = readSwitches(appHome);
  const home = await openHome(appHome, await envOfKernel(appHome, env));
  try {
    await setSwitches(home, switches);
    const name = await mustWork(home, arm, interrupt.signal);
    if (task === "check") {
      await sayProgram();
      return 0;
    }
    return await work(home, name, arm.isLocal, allOff);
  } finally {
    await home.close();
  }
}

/** Its output and its end are those of the program. */
async function work(home: Home, name: string, isLocal: boolean, allOff: boolean): Promise<number> {
  const goal = await allOf(process.stdin);
  const words = [
    ...[...WORDS, "--model", name],
    ...(isLocal ? ["--local-only"] : []),
    ...(allOff ? ["--all-off"] : []),
  ];
  const { out, notes, exit } = await runCommand(words, {
    ...{ goal, env: { ...process.env, APP_HOME: home.path } },
    ...{ cwd: process.cwd(), signal: interrupt.signal },
  });
  process.stderr.write(notes);
  process.stdout.write(out);
  return exit ?? 1;
}

async function allOf(stream: AsyncIterable<unknown>): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of stream) pieces.push(piece as Buffer);
  return Buffer.concat(pieces).toString("utf8");
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
}

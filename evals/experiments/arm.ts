/**
 * One arm of an experiment (plan §11.6), for the Arena: `node evals/experiments/arm.ts EXPERIMENT ARM [--here FOLDER]`, with the words of the
 * task on the standard input, in the work folder of an attempt. It starts a played model and a kernel of its own, sets the program up as its owner would,
 * and then runs the program itself. It knows neither the right answer nor the grader.
 *
 * Standard output is what the Arena reads: one line for each answer of the model with its counts, and the final text. The account of the
 * attempt is one line on the standard error, because a file in the work folder would be a change of the work.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Account, accountOf } from "./lib/account.ts";
import { ExperimentError } from "./lib/errors.ts";
import { type Home, openHome, switchOn, writeConfig } from "./lib/home.ts";
import { type ModelServer, startModelServer } from "./lib/model-server.ts";
import { runProduct } from "./lib/product.ts";
import { type Recording, recordingFor } from "./lib/recording.ts";
import { type ExperimentSettings, HERE, readSettings } from "./lib/settings.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

/** Ended in the reverse order, also when the attempt is stopped. */
const opened: (() => Promise<unknown>)[] = [];

async function main(words: readonly string[]): Promise<void> {
  const { experiment, arm, here } = typed(words);
  const { env } = process;
  if (env.APP_HOME === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  const began = performance.now();
  const prompt = await allOf(process.stdin);
  const settings = readSettings(experiment, arm, here);
  const recording = recordingFor(join(settings.folder, "played"), prompt);
  const servers = await startModels(settings, recording);
  const home = await openHome(env.APP_HOME, env);
  opened.push(() => home.close());
  setUp(home, settings, servers);
  await switchOn(home, settings.arm.flags);
  const task = settings.tasks.get(recording.task);
  const beginMs = Math.round(performance.now() - began);
  const said = await runProduct(
    [
      ...["run", "-", "--json", "--mode", "accept-edits", "--no-servers"],
      ...(task?.checks ?? []).flatMap((command) => ["--check", command]),
      ...settings.arm.options,
    ],
    {
      goal: prompt,
      env: { ...env, APP_HOME: home.path },
      cwd: process.cwd(),
      signal: interrupt.signal,
    },
  );
  const calls = [...servers.values()].flatMap((server) => server.calls);
  const account = await accountOf(home.system, {
    ...{ experiment, arm, task: recording.task, said, calls, beginMs },
  });
  await endAll(account);
  if (said.result === null)
    throw new ExperimentError(
      "ERR_PRODUCT",
      `the program gave no receipt (exit ${said.exit}): ${lastLine(said.notes)}`,
    );
  if (account.unrecorded > 0)
    throw new ExperimentError(
      "ERR_RECORDING_GAP",
      `${account.unrecorded} requests came for which the recording of ${recording.task} has nothing`,
    );
  for (const { usage } of calls) if (usage !== null) print({ usage });
  print({ final_text: said.result.answer ?? "" });
}

interface Typed {
  readonly experiment: string;
  readonly arm: string;
  /** The folder with the experiments. */
  readonly here: string;
}

function typed(words: readonly string[]): Typed {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: { here: { type: "string", default: HERE } },
  });
  const [experiment, arm, ...rest] = positionals;
  if (experiment === undefined || arm === undefined || rest.length > 0)
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment and the arm");
  return { experiment, arm, here: values.here };
}

async function startModels(
  { models, pace, sentTo }: ExperimentSettings,
  recording: Recording,
): Promise<ReadonlyMap<string, ModelServer>> {
  const servers = new Map<string, ModelServer>();
  for (const [model, { context_window }] of models) {
    const cassette = recording.models.get(model);
    if (cassette === undefined)
      throw new ExperimentError(
        "ERR_RECORDING_MISSING",
        `the recording of ${recording.task} has no model ${model}`,
      );
    const server = await startModelServer({
      ...{ model, cassette, contextWindow: context_window },
      ...(pace === null ? {} : { pace }),
      ...(sentTo === null ? {} : { sentTo }),
    });
    opened.push(() => server.close());
    servers.set(model, server);
  }
  return servers;
}

/** The played models have made-up prices, and nothing may cost money before the owner has allowed it. No real money stands behind this. */
const ALLOWED_USD = 5;

/** The files that an owner writes. The played models stand in them like every other server of this computer. */
function setUp(
  home: Home,
  { models, defaultModel, arm }: ExperimentSettings,
  servers: ReadonlyMap<string, ModelServer>,
): void {
  const providers = [...models].map(([id, { context_window, max_output_tokens, price }]) => ({
    ...{ id, dialect: "openai", base_url: `${servers.get(id)?.url}/v1` },
    models: [{ id, context_window, max_output_tokens, price }],
  }));
  writeConfig(home.path, "limits.json", { day: { max_cost_usd: ALLOWED_USD } });
  writeConfig(home.path, "models.json", {
    default: `${defaultModel}/${defaultModel}`,
    providers,
    ...(arm.routing.length === 0
      ? {}
      : { routing: { models: arm.routing.map((id) => `${id}/${id}`), prefer: "economy" } }),
  });
}

/** Everything ends before the account is written, so its own time is in it too. */
async function endAll(account: Account): Promise<void> {
  const began = performance.now();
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
const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

try {
  await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`arm: ${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
} finally {
  await close();
}

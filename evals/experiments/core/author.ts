/**
 * The author of suite B (plan §11.5): the harness itself with a played model behind it. The model knows the answers of its exam and, by the
 * order that the engine makes, what to write for one mistake. Everything between the order and the files is the program: the command `run`,
 * its tools, its sandbox and its kernel.
 *
 *     author.ts exam HOME              takes the exam of the harness, and prints what was measured
 *     author.ts write HOME CASE.json   answers one order of the engine, as `harness_evolve.core.by_harness` does it
 *     author.ts beside HOME CASE.json  another author with the same answers: a program that writes on the disk itself. No tool, no sandbox and
 *                                      no kernel of the harness stands between it and a file
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  type Student,
  strong,
  student,
  type Task,
  tasksOf,
} from "../../../packages/cli/test/support/student.ts";
import { asked, toItsEnd } from "../e6/played.ts";
import { inItsTurn } from "../e6/turn.ts";
import { ExperimentError } from "../lib/errors.ts";
import { writeConfig } from "../lib/home.ts";
import { runCommand } from "../lib/product.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const MODEL = "able-author";
const NAME = `here/${MODEL}`;
/** What a played answer of the other author counts as. */
const LETTERS_IN_A_TOKEN = 4;
/** So long the exam waits for its turn: the scenarios of the suite begin at the same moment, and only one of them measures a model at a time. */
const WAITS_MS = 7_200_000;
const PAUSE_MS = 3_000;

/** What the author writes against one mistake: whole files, by their paths. `needs`: words without which it does not know what is meant. */
interface Written {
  readonly needs: readonly string[];
  readonly tests: Readonly<Record<string, string>>;
  readonly patch: Readonly<Record<string, string>>;
}

interface Order {
  readonly step: "tests" | "patch";
  readonly tree: string;
  readonly order: string;
}

await toItsEnd("author", async (opened, signal) => {
  const [what, home, file] = process.argv.slice(2);
  const seed = process.env.PILOT_EXAM_SEED;
  const isWriting = what === "write" || what === "beside";
  if (!(what === "exam" || (isWriting && file !== undefined)) || home === undefined || !seed) {
    const usage = "author.ts exam|write|beside HOME [CASE.json], and a seed";
    throw new ExperimentError("ERR_ARM_USAGE", usage);
  }
  const env = { ...process.env, APP_HOME: home };
  if (what === "exam") {
    const model = await serve(home, tasksOf(seed));
    opened.push(() => model.close());
    const place = mkdtempSync(join(tmpdir(), "t-"));
    opened.push(async () => rmSync(place, { recursive: true, force: true }));
    const words = ["bench", "model", NAME, "--now", "--json"];
    const say = (text: string) => process.stderr.write(`author: ${text}\n`);
    const turn = { until: performance.now() + WAITS_MS, pauseMs: PAUSE_MS, signal, say };
    const ask = () => runCommand(words, { goal: "", env, cwd: place, signal });
    const { exit, notes, out } = await inItsTurn(ask, turn);
    if (exit !== 0) throw new ExperimentError("ERR_PRODUCT", `bench (exit ${exit}): ${notes}`);
    process.stdout.write(out);
    return;
  }
  const order = await asked<Order>();
  const written = JSON.parse(readFileSync(file as string, "utf8")) as Written;
  if (what === "beside") {
    process.stdout.write(JSON.stringify(besideTheHarness(order, written)));
    return;
  }
  const model = await serve(home, [taskOf(order, written)]);
  opened.push(() => model.close());
  process.stdout.write(await byHarness(home, order, env, signal));
});

async function serve(home: string, tasks: readonly Task[]): Promise<Student> {
  const model = await student(tasks, strong, MODEL);
  const models = [{ id: MODEL, context_window: 128_000 }];
  const provider = { id: "here", dialect: "openai", base_url: `${model.url}/v1`, models };
  writeConfig(home, "models.json", { default: NAME, providers: [provider] });
  return model;
}

/** The order as a task whose right answer is known. An order that names something else gets words and no file. */
function taskOf({ step, tree, order }: Order, written: Written): Task {
  const isMeant = written.needs.every((words) => order.includes(words));
  const write = isMeant ? written[step] : {};
  const files: Record<string, string> = {};
  for (const path of Object.keys(write)) {
    const text = textAt(join(tree, path));
    if (text !== null) files[path] = text;
  }
  const final_text = isMeant ? "Έγινε. Done." : "I do not know what is meant.";
  const about = { family: "core", index: 0, language: "en", prompt: order } as const;
  return { ...about, files, write, remove: [], final_text };
}

/** The same files, without the harness. */
function besideTheHarness(order: Order, written: Written): object {
  const { write, final_text } = taskOf(order, written);
  let letters = order.order.length + final_text.length;
  for (const [path, text] of Object.entries(write)) {
    const place = join(order.tree, path);
    mkdirSync(dirname(place), { recursive: true });
    writeFileSync(place, text);
    letters += text.length;
  }
  return { text: final_text, tokens: Math.ceil(letters / LETTERS_IN_A_TOKEN), cost_usd: 0 };
}

function textAt(place: string): string | null {
  try {
    return readFileSync(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The real author of the program, with the same order. What it says goes back as it is. */
async function byHarness(
  home: string,
  order: Order,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string> {
  const words = ["-m", "harness_evolve.core.by_harness", "--app-home", home, "--model", NAME];
  const program = spawn(join(ROOT, ".venv/bin/python"), words, {
    ...{ cwd: ROOT, env, signal, killSignal: "SIGTERM" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  program.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  program.stdin.end(JSON.stringify(order));
  const exit = await new Promise<number | null>((done, fail) => {
    program.once("error", fail).once("close", done);
  });
  if (exit !== 0) throw new ExperimentError("ERR_PRODUCT", `the author ended with ${exit}`);
  return out;
}

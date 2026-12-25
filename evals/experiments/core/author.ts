/**
 * The author of suite B (plan §11.5): the harness itself with a played model behind it. The model knows the answers of its exam and, by the
 * order that the engine makes, what to write for one mistake. Everything between the order and the files is the program: the command `run`,
 * its tools, its sandbox and its kernel.
 *
 *     author.ts exam HOME              takes the exam of the harness, and prints what was measured
 *     author.ts write HOME CASE.json   answers one order of the engine, as `harness_evolve.core.by_harness` does it
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Student,
  strong,
  student,
  type Task,
  tasksOf,
} from "../../../packages/cli/test/support/student.ts";
import { asked, toItsEnd } from "../e6/played.ts";
import { ExperimentError } from "../lib/errors.ts";
import { writeConfig } from "../lib/home.ts";
import { runCommand } from "../lib/product.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const MODEL = "able-author";
const NAME = `here/${MODEL}`;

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
  const isComplete = what === "exam" || (what === "write" && file !== undefined);
  if (!isComplete || home === undefined || !seed)
    throw new ExperimentError("ERR_ARM_USAGE", "author.ts exam|write HOME [CASE.json], and a seed");
  const env = { ...process.env, APP_HOME: home };
  if (what === "exam") {
    const model = await serve(home, tasksOf(seed));
    opened.push(() => model.close());
    const place = mkdtempSync(join(tmpdir(), "t-"));
    opened.push(async () => rmSync(place, { recursive: true, force: true }));
    const words = ["bench", "model", NAME, "--now", "--json"];
    const { exit, notes, out } = await runCommand(words, { goal: "", env, cwd: place, signal });
    if (exit !== 0) throw new ExperimentError("ERR_PRODUCT", `bench (exit ${exit}): ${notes}`);
    process.stdout.write(out);
    return;
  }
  const order = await asked<Order>();
  const written = JSON.parse(readFileSync(file as string, "utf8")) as Written;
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

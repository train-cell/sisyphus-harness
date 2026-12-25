/**
 * The critic of the pilot (plan §10.3): the command `evolve critic` with a played model behind it, which has taken the real exam first.
 * `critic.ts HOME CANDIDATE EXPERIMENT` is what the prover starts, with its own two words at the end. The kernel believes a yes only from a
 * model that is able enough, so without the exam the change would have to wait for its owner.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  type Kind,
  strong,
  student,
  type Task,
  tasksOf,
} from "../../../packages/cli/test/support/student.ts";
import { ExperimentError } from "../lib/errors.ts";
import { writeConfig } from "../lib/home.ts";
import { runCommand } from "../lib/product.ts";
import { toItsEnd } from "./played.ts";
import { inItsTurn } from "./turn.ts";

const MODEL = "careful-critic";
const NAME = `here/${MODEL}`;
/** The first words of the question that the kernel makes (`crates/harness-kernel/src/critic.rs`). */
const QUESTION = "Two versions of the same part";
const MAY_BE_USED = { may_be_used: true, why: "Δεν βρήκα κάτι που να την εμποδίζει." };
/**
 * So long it waits for its turn, both times together. The prover ends a critic after 1,200 s (`CommandCritic`), and what is left is for the
 * exam. Whoever waited for longer would be ended without a word about the reason.
 */
const WAITS_MS = 900_000;
const PAUSE_MS = 3_000;
const ANSWER = `I looked for a reason and found none.\n${JSON.stringify({ A: MAY_BE_USED, B: MAY_BE_USED })}`;

await toItsEnd("critic", async (opened, signal) => {
  const [home, candidate, experiment] = process.argv.slice(2);
  const seed = process.env.PILOT_EXAM_SEED;
  if (home === undefined || candidate === undefined || experiment === undefined || !seed)
    throw new ExperimentError("ERR_ARM_USAGE", "critic.ts HOME CANDIDATE EXPERIMENT, and a seed");
  const about: Task = {
    ...{ family: "critic", index: 0, language: "en", prompt: QUESTION },
    ...{ files: {}, write: {}, remove: [], final_text: ANSWER },
  };
  const kind: Kind = (task, turn, tools) =>
    task?.family === "critic" ? { text: ANSWER } : strong(task, turn, tools);
  const model = await student([about, ...tasksOf(seed)], kind, MODEL);
  opened.push(() => model.close());
  const models = [{ id: MODEL, context_window: 128_000 }];
  const provider = { id: "here", dialect: "openai", base_url: `${model.url}/v1`, models };
  writeConfig(home, "models.json", { default: NAME, providers: [provider] });
  const place = mkdtempSync(join(tmpdir(), "t-"));
  opened.push(async () => rmSync(place, { recursive: true, force: true }));
  const env = { ...process.env, APP_HOME: home };
  const until = performance.now() + WAITS_MS;
  const say = (text: string) => void process.stderr.write(`critic: ${text}\n`);
  const turn = { until, pauseMs: PAUSE_MS, signal, say };
  for (const words of [
    ["bench", "model", NAME, "--now", "--json"],
    ["evolve", "critic", candidate, experiment, "--model", NAME, "--json"],
  ]) {
    const ask = () => runCommand(words, { goal: "", env, cwd: place, signal });
    const { exit, notes } = await inItsTurn(ask, turn);
    if (exit !== 0)
      throw new ExperimentError("ERR_PRODUCT", `${words.join(" ")} (exit ${exit}): ${notes}`);
  }
});

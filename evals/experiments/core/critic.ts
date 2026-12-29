/**
 * The critic of suite B: the played model of the pilot (`../e6/critic.ts`), which says the same words to the same question. That one takes
 * its exam each time that it starts. The prover starts a critic once more when it gave no answer, and the exercises of a seed are given to a
 * model only once. So the second start always failed at its exam, whatever had stopped the first one. This one asks first what the kernel
 * knows about the model, and one that was measured already goes on with the question.
 *
 * The script of the pilot stays as it is, because its bytes are a part of what the stored runs of the pilot were played with.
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
import { toItsEnd } from "../e6/played.ts";
import { inItsTurn } from "../e6/turn.ts";
import { ExperimentError } from "../lib/errors.ts";
import { writeConfig } from "../lib/home.ts";
import { runCommand } from "../lib/product.ts";

const MODEL = "careful-critic";
const NAME = `here/${MODEL}`;
/** The first words of the question that the kernel makes. */
const QUESTION = "Two versions of the same part";
const MAY_BE_USED = { may_be_used: true, why: "Δεν βρήκα κάτι που να την εμποδίζει." };
const ANSWER = `I looked for a reason and found none.\n${JSON.stringify({ A: MAY_BE_USED, B: MAY_BE_USED })}`;
/** So long it waits for its turn, all times together. The prover ends a critic after 1,200 s, and what is left is for the exam. */
const WAITS_MS = 900_000;
const PAUSE_MS = 3_000;
const EXAM = ["bench", "model", NAME, "--now", "--json"];

/** What `models --json` says about each model. Without evidence nobody has measured it, or what was measured does not count any more. */
interface Models {
  readonly levels: Readonly<Record<string, { readonly evidence: object | null } | undefined>>;
}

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
  const say = (text: string) => void process.stderr.write(`critic: ${text}\n`);
  const turn = { until: performance.now() + WAITS_MS, pauseMs: PAUSE_MS, signal, say };
  const does = async (words: readonly string[]) => {
    const ask = () => runCommand(words, { goal: "", env, cwd: place, signal });
    const { exit, notes, out } = await inItsTurn(ask, turn);
    if (exit !== 0)
      throw new ExperimentError("ERR_PRODUCT", `${words.join(" ")} (exit ${exit}): ${notes}`);
    return out;
  };
  const { levels } = JSON.parse(await does(["models", "--json"])) as Models;
  if (levels[NAME]?.evidence) say("was measured already, so it takes no exam");
  else await does(EXAM);
  await does(["evolve", "critic", candidate, experiment, "--model", NAME, "--json"]);
});

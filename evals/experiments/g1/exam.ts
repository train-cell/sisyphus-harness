/**
 * The model that writes the tool packs of G1 takes the exam (plan §11.5, Appendix J3): `bench model` in the home of the person, with a
 * played model behind it that knows the right answers. What a model may write is measured and not believed, so without this `grow` asks
 * nobody. `exam.ts HOME`, with the seed of the exam in PILOT_EXAM_SEED, prints which model was measured, for the file of `grow --writer`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { strong, student, tasksOf } from "../../../packages/cli/test/support/student.ts";
import { toItsEnd } from "../e6/played.ts";
import { inItsTurn } from "../e6/turn.ts";
import { ExperimentError } from "../lib/errors.ts";
import { writeConfig } from "../lib/home.ts";
import { runCommand } from "../lib/product.ts";

const [PROVIDER, MODEL] = ["here", "careful-writer"];
const NAME = `${PROVIDER}/${MODEL}`;
/** So long it waits for its turn when another measurement works on this computer. */
const WAITS_MS = 900_000;
const PAUSE_MS = 3_000;

await toItsEnd("exam", async (opened, signal) => {
  const [home] = process.argv.slice(2);
  const seed = process.env.PILOT_EXAM_SEED;
  if (home === undefined || !seed)
    throw new ExperimentError("ERR_ARM_USAGE", "exam.ts HOME, and a seed");
  const model = await student(tasksOf(seed), strong, MODEL);
  opened.push(() => model.close());
  const models = [{ id: MODEL, context_window: 128_000 }];
  const provider = { id: PROVIDER, dialect: "openai", base_url: `${model.url}/v1`, models };
  writeConfig(home, "models.json", { default: NAME, providers: [provider] });
  const place = mkdtempSync(join(tmpdir(), "t-"));
  opened.push(async () => rmSync(place, { recursive: true, force: true }));
  const env = { ...process.env, APP_HOME: home };
  const words = ["bench", "model", NAME, "--now", "--json"];
  const ask = () => runCommand(words, { goal: "", env, cwd: place, signal });
  const say = (text: string) => void process.stderr.write(`exam: ${text}\n`);
  const turn = { until: performance.now() + WAITS_MS, pauseMs: PAUSE_MS, signal, say };
  const { exit, out, notes } = await inItsTurn(ask, turn);
  if (exit !== 0) throw new ExperimentError("ERR_PRODUCT", `no exam (exit ${exit}): ${notes}`);
  const { receipt, level } = JSON.parse(out);
  process.stdout.write(`${JSON.stringify({ model: receipt.model, level: level.level })}\n`);
});

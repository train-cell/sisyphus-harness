/**
 * Runs test files of TypeScript for the judge, and reports through the pipe that only the judge has given it:
 *
 *   node python/harness_eval/core/behind/vitest_run.ts <run|names> <workers> <file>…
 *
 * vitest gives each file a program of its own. What such a program loads comes over its own channel, from the memory of this one:
 * the usual way is a file in the folder for temporary files, and there the code of a change could put another text for the tests
 * after it. The same channel brings the results, and a program can say on it whatever it wants. So each may speak for its own file
 * only, and what it has once called a failure stays one. The rest that it says about its own file nobody can prove
 * (`docs/guides/CORE-CHANGES.md`).
 */
import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { createVitest, ForksPoolWorker, type TestModule } from "vitest/node";

type Options = ConstructorParameters<typeof ForksPoolWorker>[0];
type Call = { m?: unknown; a?: unknown };
type Task = { id?: unknown; tasks?: Task[] };
type Loose = { message?: string; stack?: string; cause?: unknown; VITEST_TEST_PATH?: string };

const pipe = Number(process.env["HARNESS_TOLD"]);
delete process.env["HARNESS_TOLD"];
const [what, workers, ...files] = process.argv.slice(2);
const places = files.map((file) => resolve(file));
/** The number of each file, with which the number of each of its tests begins. */
const ids = new Map<string, string>();
const strange: string[] = [];
const POOL = "judged";
/** The files that went through the pool below. One that did not has no report. */
const seen = new Set<string>();

const everyId = (task: Task): unknown[] => [task.id, ...(task.tasks ?? []).flatMap(everyId)];

/** The numbers of all tests that this call says something about. */
function spokenOf({ m: method, a: words }: Call): unknown[] {
  const [first] = Array.isArray(words) ? words : [];
  if (method === "onQueued") return everyId(first as Task);
  if (method === "onCollected") return (first as Task[]).flatMap(everyId);
  if (method === "onTaskUpdate") return (words as unknown[][][]).flat().map(([id]) => id);
  if (method === "onTaskArtifactRecord" || method === "onTestBenchmark") return [first];
  return [];
}

/** The tests of which this call takes back that they have failed. */
function takenBack({ m: method, a: words }: Call, failed: Set<unknown>): unknown[] {
  if (method !== "onTaskUpdate") return [];
  const [packs] = words as [[unknown, { state?: string } | undefined][]];
  const back = packs.filter(([id, result]) => failed.has(id) && result?.state !== "fail");
  for (const [id, result] of packs) if (result?.state === "fail") failed.add(id);
  return back;
}

class OwnFileOnly extends ForksPoolWorker {
  override cacheFs = false;
  #own: string[] = [];
  readonly #failed = new Set<unknown>();

  override send(message: Parameters<ForksPoolWorker["send"]>[0]): void {
    if ("context" in message && "files" in message.context) {
      const names = message.context.files.map(({ filepath }) => filepath);
      for (const name of names) seen.add(name);
      this.#own = names.map((name) => ids.get(name) ?? "");
    }
    super.send(message);
  }

  override deserialize(message: unknown): unknown {
    const isOwn = (id: unknown) =>
      this.#own.some((own) => own !== "" && (id === own || String(id).startsWith(`${own}_`)));
    const call = (message ?? {}) as Call;
    const why = spokenOf(call).some((id) => !isOwn(id))
      ? "a test file has spoken for another one"
      : takenBack(call, this.#failed).length > 0
        ? "a test that has failed was called a good one afterwards"
        : "";
    if (why === "") return message;
    strange.push(why);
    throw new Error(why);
  }
}

const told = (errors: readonly { message: string; stack?: string }[] | undefined) =>
  (errors ?? []).map((error) => error.stack || error.message || String(error));

/** What the hooks have said: vitest leaves the tests out when one before them fails, and it lets them
 * pass when one behind them does. So `errors` of the file has what no test can say. */
function ofFile(module: TestModule) {
  const errors = told(module.errors());
  for (const suite of module.children.allSuites()) errors.push(...told(suite.errors()));
  const tests = [...module.children.allTests()].map((test) => {
    const result = test.result();
    const names = [test.name];
    const hooks = told(module.errors());
    for (let above = test.parent; above.type === "suite"; above = above.parent) {
      names.unshift(above.name);
      hooks.push(...told(above.errors()));
    }
    const isAsked = test.options.mode === "run" || test.options.mode === "only";
    const neverBegan = isAsked && result.state === "skipped" && hooks.length > 0;
    return {
      name: names.join(" > "),
      how: neverBegan ? "failed" : result.state,
      errors: neverBegan ? hooks : told(result.errors),
    };
  });
  return { file: module.moduleId, how: module.state(), errors, tests };
}

const vitest = await createVitest(
  "test",
  {
    watch: false,
    run: true,
    cache: false,
    maxWorkers: Number(workers),
    // The report below has everything that somebody needs.
    reporters: [{}],
  },
  { cacheDir: resolve(process.env["TMPDIR"] ?? "", "vite") },
);
// The settings of the repository name a pool too, and they win over the options above.
const { config } = vitest.getRootProject();
Object.assign(config, {
  pool: POOL,
  poolRunner: { name: POOL, createPoolWorker: (options: Options) => new OwnFileOnly(options) },
});
const chosen = places.flatMap((place) => vitest.getRootProject().createSpecification(place));
for (const one of chosen) ids.set(one.moduleId, one.taskId);
const { testModules, unhandledErrors } =
  what === "names" ? await vitest.collectTests(chosen) : await vitest.runTestSpecifications(chosen);
if (testModules.some(({ moduleId }) => !seen.has(moduleId)))
  throw new Error("another pool has worked");
const report = {
  files: testModules.map(ofFile),
  loose: unhandledErrors.map((error) => {
    const { message, stack, cause, VITEST_TEST_PATH: path } = error as Loose;
    // The file of a program that has ended by itself stands only in the reason behind the error.
    const words = [stack || message || String(error), (cause as Loose | undefined)?.message ?? ""];
    return { file: path ?? "", error: words.join("\n") };
  }),
  strange,
};
await vitest.close();
const bytes = Buffer.from(JSON.stringify(report));
for (let at = 0; at < bytes.length; at += writeSync(pipe, bytes, at));
// Whatever a test has left open here should not hold up the end.
process.exit(0);

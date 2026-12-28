/**
 * Runs test files of TypeScript for the judge, and reports through the pipe that only the judge has given it:
 *
 *   node python/harness_eval/core/behind/vitest_run.ts <run|names> <workers> <quiet ms> <file>…
 *
 * vitest gives each file a program of its own. What such a program loads comes over its own channel, from the memory of this one:
 * the usual way is a file in the folder for temporary files, and there the code of a change could put another text for the tests
 * after it. The same channel brings the results, and a program can say on it whatever it wants. So each may speak for its own file
 * only, and what it has once called a failure stays one. The rest that it says about its own file nobody can prove
 * (`docs/guides/CORE-CHANGES.md`).
 *
 * A test in a loop without an end never looks at the clock again, so no limit of vitest ends it. A program that says nothing for the
 * quiet time is ended here, and the others go on.
 */
import type { ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { createVitest, ForksPoolWorker, type TestModule } from "vitest/node";

type Options = ConstructorParameters<typeof ForksPoolWorker>[0];
type Call = { m?: unknown; a?: unknown };
type Task = { id?: unknown; tasks?: Task[] };
type Failure = { message: string; stack?: string; cause?: Failure };
type Loose = { message?: string; stack?: string; cause?: unknown; VITEST_TEST_PATH?: string };

const pipe = Number(process.env["HARNESS_TOLD"]);
delete process.env["HARNESS_TOLD"];
const [what, workers, quietMs, ...files] = process.argv.slice(2);
const places = files.map((file) => resolve(file));
/** The number of each file, with which the number of each of its tests begins. */
const ids = new Map<string, string>();
const strange: string[] = [];
const POOL = "judged";
const MOST_CAUSES = 5;
const LOOK_MS = 500;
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
  #heard = 0;
  #watch: NodeJS.Timeout | undefined;

  override send(message: Parameters<ForksPoolWorker["send"]>[0]): void {
    if ("context" in message && "files" in message.context) {
      const names = message.context.files.map(({ filepath }) => filepath);
      for (const name of names) seen.add(name);
      this.#own = names.map((name) => ids.get(name) ?? "");
      this.#heard = Date.now();
      this.#watch ??= setInterval(() => this.#endWhenSilent(), LOOK_MS);
    }
    super.send(message);
  }

  #endWhenSilent(): void {
    if (Date.now() - this.#heard < Number(quietMs)) return;
    clearInterval(this.#watch);
    // vitest keeps the program for itself. When it ends, what it has not finished counts as broken.
    (Reflect.get(this, "_fork") as ChildProcess | undefined)?.kill("SIGKILL");
  }

  override async stop(): Promise<void> {
    clearInterval(this.#watch);
    await super.stop();
  }

  override deserialize(message: unknown): unknown {
    this.#heard = Date.now();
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

const told = (errors: readonly Failure[] | undefined) =>
  (errors ?? []).map((error) => error.stack || error.message || String(error));

/** What stands behind these errors. `fetch` says only that it has failed, and its cause says why. */
function causes(errors: readonly Failure[] | undefined): string[] {
  const found: string[] = [];
  for (const error of errors ?? []) {
    let { cause } = error;
    // One can be the cause of itself.
    for (let more = MOST_CAUSES; cause && more > 0; more -= 1, cause = cause.cause)
      found.push(String(cause.message ?? cause));
  }
  return found;
}

/** What the hooks have said: vitest leaves the tests out when one before them fails, and it lets them
 * pass when one behind them does. So `errors` of the file has what no test can say. */
function ofFile(module: TestModule) {
  const ofHooks = [module, ...module.children.allSuites()].flatMap((one) => one.errors());
  const tests = [...module.children.allTests()].map((test) => {
    const result = test.result();
    const names = [test.name];
    const hooks = [...module.errors()];
    for (let above = test.parent; above.type === "suite"; above = above.parent) {
      names.unshift(above.name);
      hooks.push(...above.errors());
    }
    const isAsked = test.options.mode === "run" || test.options.mode === "only";
    const neverBegan = isAsked && result.state === "skipped" && hooks.length > 0;
    const errors = neverBegan ? hooks : result.errors;
    // It has failed and was asked again until it passed.
    const isTakenBack = test.diagnostic()?.flaky === true;
    return {
      name: names.join(" > "),
      how: neverBegan || isTakenBack ? "failed" : result.state,
      errors: told(errors),
      causes: causes(errors),
    };
  });
  const errors = told(ofHooks);
  return { file: module.moduleId, how: module.state(), errors, causes: causes(ofHooks), tests };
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

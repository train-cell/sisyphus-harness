/**
 * The conformance kit. It starts its own kernel in a home of its own, runs the checks that a plugin must pass before it is offered,
 * and stops the kernel again. The checks: content, rights and scopes, the ring as the kernel sees it, prompt cost, package and restore,
 * the plugin's own cases, its own tests, and the host's behavior with a plugin that fails, hangs or floods its output. Each check is
 * judged here, outside the sandbox, from plain answers. A check that fails says why. An error that the SDK did not raise is not turned
 * into a result: it stops the kit.
 */
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HookEnd } from "@harness/hooks";
import type { KernelClient } from "@harness/protocol";
import { type Clock, systemClock } from "@harness/runtime";
import { canonicalJson, loadCases, type NegativeCase, type PluginCases } from "./cases.ts";
import { OrganError, type OrganErrorCode } from "./errors.ts";
import { sha256Of } from "./files.ts";
import { withKernel } from "./kernel-home.ts";
import { kernelRingOf } from "./kernel-ring.ts";
import { type OrganKind, RING_RANK } from "./kinds.ts";
import { loadPackage, loadSource, type Plugin, packFolder } from "./plugin.ts";
import { checkKindRing, PROMPT_BUDGET_TOKENS } from "./policy.ts";
import { isText, SCRIPT_EXTENSIONS } from "./ring.ts";
import {
  commandWords,
  hasRight,
  isTextTest,
  type PluginAnswer,
  PluginRun,
  testWords,
} from "./run.ts";
import { findingsOf } from "./scan.ts";

/** Fewest counted cases that the plugin must hold. Each organ is tested against at least this many refusals. */
export const MIN_NEGATIVE = 10;
/** The output of a hook above this many bytes is not an answer. It is the same limit that the hook runner uses. */
const OUTPUT_LIMIT_BYTES = 64 * 1024;
const CASE_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 30_000;
/** A hanging plugin must be stopped within this time, in milliseconds. */
const HANG_TIMEOUT_MS = 3_000;
const HANG_LIMIT_MS = 60_000;
/** The code that the fixed probe refuses every input with. */
const PROBE_CODE = "ERR_PROBE";

/** The probe that checks the host. It is a fixed program: the kit copies it and writes only the behavior that it reads. */
const PROBE = fileURLToPath(new URL("./probes/probe.mjs", import.meta.url));
const PROBE_MANIFEST = {
  organ_id: "organ-sdk-probe",
  owner: "owner",
  purpose: "Ο έλεγχος του κεντρικού προγράμματος",
  kind: "toolpack",
  ring: "ring_2b",
  version: "0.1.0",
  permissions: [{ permission: "process_exec", scopes: ["entry.mjs"] }],
  prompt_cost_tokens: 1,
  flags: [],
  compatibility: { protocol_min: { major: 1, minor: 0 }, protocol_max: { major: 1, minor: 3 } },
  inputs: [],
  outputs: [],
  // The schema needs one test. The kit never runs the tests of the probe: the file is only there to name a fixture.
  tests: [
    {
      test_id: "probe-1",
      description: "Ο έλεγχος έχει ένα αρχείο συμπεριφοράς",
      command: ["organ-sdk", "text-test", "behavior.json"],
    },
  ],
  uninstall: ["Διαγραφή του φακέλου του ελέγχου"],
  files: [],
};

export interface Check {
  readonly id: string;
  readonly ok: boolean;
  /** The code of the rule that refused, or null when the check failed without one. */
  readonly code: OrganErrorCode | null;
  /** Safe to show: file names, line numbers and case IDs, never the text that was found or the values of the inputs. */
  readonly detail: string;
}

export interface CheckEnv {
  /** A folder for the kit's own work. The kit makes one folder in it and removes that folder when it is done. */
  readonly scratch: string;
  readonly clock?: Clock;
  /** The kernel binary. Without it the environment variable HARNESS_KERNEL_BIN is used. */
  readonly kernelBinary?: string;
}

export interface Conformance {
  readonly organ_id: string;
  readonly organ_kind: OrganKind;
  readonly version: string;
  readonly manifest_sha256: string;
  readonly checks: readonly Check[];
  readonly checks_total: number;
  readonly checks_passed: number;
  readonly passed: boolean;
  /** Negative cases that the plugin declared, and how many of them repeat the input of another case. */
  readonly negative_declared: number;
  readonly negative_duplicates: number;
  /** Cases that the empty program or the generic refusal gives the same way: they count for nothing. */
  readonly negative_trivial: number;
  /** Counted cases: distinct, not trivial. */
  readonly negative_total: number;
  /** Counted cases that the plugin refuses with the stated code. */
  readonly negative_refused: number;
  readonly positive_accepted: number;
  readonly prompt_tokens: number;
  readonly checked_utc: string;
}

interface Context {
  readonly client: KernelClient;
  /** The home of the kit's own kernel. */
  readonly home: string;
  /** The folder of this check's copies. */
  readonly work: string;
  readonly clock: Clock;
}

interface Judged {
  readonly declared: number;
  readonly duplicates: number;
  readonly trivial: number;
  readonly total: number;
  readonly refused: number;
  readonly missed: readonly string[];
  readonly positiveAccepted: number;
}

const NOTHING: Judged = {
  declared: 0,
  duplicates: 0,
  trivial: 0,
  total: 0,
  refused: 0,
  missed: [],
  positiveAccepted: 0,
};

function pass(id: string, detail: string): Check {
  return { id, ok: true, code: null, detail };
}

function fail(id: string, code: OrganErrorCode | null, detail: string): Check {
  return { id, ok: false, code, detail };
}

/** Runs one check. A refusal of the SDK becomes a failed check; any other error stops the kit. */
async function attempt(id: string, body: () => Promise<Check>): Promise<Check> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof OrganError) return fail(id, error.code, error.message);
    throw error;
  }
}

/** Files that the model never reads: the kit's input, and the programs of the plugin. */
const KIT_INPUT = new Set(["organ.json", "checksums.json", "cases.json"]);
function promptExcluded(path: string): boolean {
  if (KIT_INPUT.has(path)) return true;
  const dot = path.lastIndexOf(".");
  return dot !== -1 && SCRIPT_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

function contentScan(plugin: Plugin): Check {
  const [first] = findingsOf(plugin.files);
  if (first === undefined)
    return pass("content_scan", "no secret, hidden character or personal data");
  return fail("content_scan", first.code, `${first.path} line ${first.line}`);
}

/** Runs the tests of the plugin in `root` through the kernel's sandbox. Returns the IDs of the tests that did not exit with 0. */
async function runTests(
  root: string,
  plugin: Plugin,
  ctx: Context,
  label: string,
): Promise<string[]> {
  const tests = plugin.manifest.tests;
  // A text test is the SDK's own program, so it needs no right of the organ. Any other test starts a program of the organ.
  if (tests.some((test) => !isTextTest(test.command)) && !hasRight(plugin, "process_exec"))
    throw new OrganError(
      "ERR_RIGHT_NOT_DECLARED",
      "the tests start a program, so the plugin must declare process_exec",
    );
  const words = tests.map((test) => testWords(root, test.command));
  const run = await PluginRun.open(
    {
      client: ctx.client,
      appHome: ctx.home,
      root,
      goal: `Ελέγχει τα τεστ (${label})`,
      mode: "plan",
    },
    words,
  );
  try {
    const failed: string[] = [];
    for (const [index, test] of tests.entries()) {
      const command = words[index];
      if (command === undefined) throw new OrganError("ERR_TEST_COMMAND", "a test has no command");
      const end = await run.command(command, {}, TEST_TIMEOUT_MS, new AbortController().signal);
      if (end.code !== 0) failed.push(test.test_id);
    }
    return failed;
  } finally {
    run.close();
  }
}

/** Runs the entry of `plugin` once for each input and returns the answer of each run, in the order of the inputs. */
async function answersOf(
  plugin: Plugin,
  inputs: readonly unknown[],
  ctx: Context,
): Promise<PluginAnswer[]> {
  if (!hasRight(plugin, "process_exec"))
    throw new OrganError(
      "ERR_RIGHT_NOT_DECLARED",
      "the plugin runs its entry, so it must declare process_exec",
    );
  const run = await PluginRun.open(
    {
      client: ctx.client,
      appHome: ctx.home,
      root: plugin.folder,
      goal: "Ελέγχει τις περιπτώσεις του",
      mode: "plan",
    },
    [commandWords(plugin.folder, "entry.mjs")],
  );
  try {
    const answers: PluginAnswer[] = [];
    for (const input of inputs) {
      const end = await run.call(
        plugin,
        "entry.mjs",
        input,
        CASE_TIMEOUT_MS,
        new AbortController().signal,
      );
      answers.push(PluginRun.answerOf(end));
    }
    return answers;
  } finally {
    run.close();
  }
}

/**
 * Judges the cases of the plugin. Each distinct negative input is run through the plugin, and through two controls: the same
 * program with an empty entry, and the fixed probe that refuses every input with one generic code. A case that a control gives the
 * stated code counts for nothing. The positive inputs must be accepted by the plugin at least once.
 */
async function judgeCases(plugin: Plugin, cases: PluginCases, ctx: Context): Promise<Judged> {
  const distinct = new Map<string, NegativeCase>();
  for (const item of cases.negative) {
    const key = canonicalJson(item.input);
    if (!distinct.has(key)) distinct.set(key, item);
  }
  const negatives = [...distinct.values()];
  const duplicates = cases.negative.length - negatives.length;
  const inputs = [
    ...negatives.map((item) => item.input),
    ...cases.positive.map((item) => item.input),
  ];
  if (inputs.length === 0) return { ...NOTHING, declared: cases.negative.length, duplicates };

  const own = await answersOf(plugin, inputs, ctx);
  let emptyCodes: (string | null)[] = [];
  let genericCode: string | null = null;
  if (negatives.length > 0) {
    const emptyDir = join(ctx.work, "empty-program");
    cpSync(plugin.folder, emptyDir, { recursive: true });
    writeFileSync(join(emptyDir, "entry.mjs"), "export {};\n");
    const empty = await answersOf(
      loadSource(emptyDir),
      negatives.map((item) => item.input),
      ctx,
    );
    emptyCodes = empty.map((answer) => (answer.ok ? null : answer.code));
    const generic = await probe("throw", ctx, PROBE_TIMEOUT_MS);
    genericCode = generic.answer.ok ? null : generic.answer.code;
  }

  let trivial = 0;
  let total = 0;
  let refused = 0;
  const missed: string[] = [];
  negatives.forEach((item, index) => {
    // The controls are measured, not assumed: a case that either control gives the stated code counts for nothing.
    const controlled = emptyCodes[index] === item.refuse || genericCode === item.refuse;
    if (controlled) {
      trivial += 1;
      return;
    }
    total += 1;
    const answer = own[index];
    if (answer?.ok === false && answer.code === item.refuse) refused += 1;
    else missed.push(item.case_id);
  });
  const positiveAccepted = own
    .slice(negatives.length)
    .filter((answer) => answer.ok === true).length;
  return {
    declared: cases.negative.length,
    duplicates,
    trivial,
    total,
    refused,
    missed,
    positiveAccepted,
  };
}

/** Starts the fixed probe as a plugin of its own, with the behavior `mode`, and returns how the host ended and answered. */
async function probe(
  mode: "throw" | "hang" | "flood",
  ctx: Context,
  timeoutMs: number,
): Promise<{ end: HookEnd; answer: PluginAnswer }> {
  const dir = join(ctx.work, `probe-${mode}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "entry.mjs"), readFileSync(PROBE));
  writeFileSync(join(dir, "behavior.json"), JSON.stringify({ mode }));
  writeFileSync(join(dir, "organ.json"), `${JSON.stringify(PROBE_MANIFEST, null, 2)}\n`);
  const plugin = loadSource(dir);
  const run = await PluginRun.open(
    {
      client: ctx.client,
      appHome: ctx.home,
      root: dir,
      goal: "Ελέγχει το κεντρικό πρόγραμμα",
      mode: "plan",
    },
    [commandWords(dir, "entry.mjs")],
  );
  try {
    const end = await run.call(plugin, "entry.mjs", {}, timeoutMs, new AbortController().signal);
    return { end, answer: PluginRun.answerOf(end) };
  } finally {
    run.close();
  }
}

/** Runs the checks on `plugin` with the kernel of the kit and returns the conformance, which is what the receipt is made of. */
export async function checkPlugin(plugin: Plugin, env: CheckEnv): Promise<Conformance> {
  const clock = env.clock ?? systemClock;
  // The folder is short on purpose: the kernel's socket is inside the home, and the system limits the whole path.
  const work = mkdtempSync(join(realpathSync(env.scratch), "k-"));
  try {
    const home = join(work, "h");
    mkdirSync(home);
    return await withKernel(realpathSync(home), env.kernelBinary, (client, kernelHome) =>
      judge(plugin, { client, home: kernelHome, work, clock }),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function judge(plugin: Plugin, ctx: Context): Promise<Conformance> {
  const root = plugin.folder;
  const checks: Check[] = [];
  let promptTokens = 0;

  checks.push(pass("manifest", "the manifest loads and every file is read as text"));
  checks.push(contentScan(plugin));
  checks.push(
    await attempt("ring_allowed", async () => {
      checkKindRing(plugin.manifest.kind, plugin.manifest.ring);
      return pass(
        "ring_allowed",
        `a ${plugin.manifest.kind} is delivered in ${plugin.manifest.ring}`,
      );
    }),
  );
  checks.push(
    await attempt("ring_kernel", async () => {
      const kernel = await kernelRingOf(
        ctx.client,
        ctx.home,
        plugin,
        `check-${randomUUID().slice(0, 8)}`,
      );
      const declared = plugin.manifest.ring;
      if (RING_RANK[declared] < RING_RANK[kernel])
        return fail(
          "ring_kernel",
          "ERR_RING_TOO_LOW",
          `the kernel needs ${kernel}, the manifest says ${declared}`,
        );
      return pass("ring_kernel", `the kernel accepts ${declared} (it needs ${kernel})`);
    }),
  );
  checks.push(
    await attempt("prompt_cost", async () => {
      // The text that a model may read: every text file except the kit's own input (the manifest, the checksums and the cases)
      // and the programs, which run in the sandbox and are never given to the model.
      const text = plugin.files
        .filter((file) => isText(file.bytes) && !promptExcluded(file.path))
        .map((file) => `# ${file.path}\n${new TextDecoder().decode(file.bytes)}`)
        .join("\n");
      // The kernel admits on the upper bound, so the kit measures that bound too.
      const counted = await ctx.client.call("tokenizer.count", { text });
      promptTokens = counted.upper_bound;
      const declared = plugin.manifest.prompt_cost_tokens;
      if (promptTokens > declared || promptTokens > PROMPT_BUDGET_TOKENS)
        return fail(
          "prompt_cost",
          "ERR_PROMPT_BUDGET",
          `measured ${promptTokens} tokens, declared ${declared}, budget ${PROMPT_BUDGET_TOKENS}`,
        );
      return pass("prompt_cost", `measured ${promptTokens} tokens, declared ${declared}`);
    }),
  );

  const pack = join(ctx.work, "pack");
  checks.push(
    await attempt("package", async () => {
      packFolder(root, pack);
      const again = loadPackage(pack);
      if (again.digest !== plugin.digest)
        return fail(
          "package",
          "ERR_DIGEST",
          "the package has another version digest than the folder",
        );
      return pass("package", `version digest ${again.digest.slice(0, 12)}`);
    }),
  );
  checks.push(
    await attempt("restore_bytes", async () => {
      // The package is the restore point: a copy restored from it must match the folder byte for byte.
      const restore = join(ctx.work, "restore");
      cpSync(pack, restore, { recursive: true });
      const restored = loadPackage(restore);
      const same =
        restored.files.length === plugin.files.length &&
        restored.files.every((file, index) => {
          const original = plugin.files[index];
          return (
            original !== undefined &&
            file.path === original.path &&
            Buffer.compare(Buffer.from(file.bytes), Buffer.from(original.bytes)) === 0
          );
        });
      if (!same)
        return fail("restore_bytes", "ERR_DIGEST", "the restored files differ from the folder");
      return pass("restore_bytes", `${restored.files.length} files restored byte for byte`);
    }),
  );

  let cases: PluginCases = { negative: [], positive: [] };
  let judged: Judged = NOTHING;
  checks.push(
    await attempt("cases_file", async () => {
      cases = loadCases(root);
      return pass(
        "cases_file",
        `${cases.negative.length} negative and ${cases.positive.length} positive cases declared`,
      );
    }),
  );
  checks.push(
    await attempt("cases_run", async () => {
      judged = await judgeCases(plugin, cases, ctx);
      return pass(
        "cases_run",
        `${judged.total} counted cases, ${judged.positiveAccepted} accepted inputs`,
      );
    }),
  );
  checks.push(
    judged.total >= MIN_NEGATIVE
      ? pass("negative_minimum", `${judged.total} counted negative cases`)
      : fail(
          "negative_minimum",
          "ERR_TOO_FEW_NEGATIVE",
          `${judged.total} counted negative cases, ${MIN_NEGATIVE} needed`,
        ),
  );
  const note = `${judged.trivial} count for nothing, ${judged.duplicates} repeated`;
  checks.push(
    judged.missed.length === 0
      ? pass("negative_battery", `${judged.refused} of ${judged.total} refused as stated; ${note}`)
      : fail(
          "negative_battery",
          null,
          `not refused as stated: ${judged.missed.join(", ")}; ${note}`,
        ),
  );
  checks.push(
    judged.positiveAccepted >= 1
      ? pass("positive_accepted", `${judged.positiveAccepted} positive inputs accepted`)
      : fail(
          "positive_accepted",
          null,
          "no positive input is accepted, so the refusals prove nothing",
        ),
  );

  checks.push(
    await attempt("own_tests", async () => {
      if (plugin.manifest.tests.length === 0) return pass("own_tests", "the plugin has no tests");
      const failed = await runTests(root, plugin, ctx, "own");
      if (failed.length === 0)
        return pass("own_tests", `${plugin.manifest.tests.length} tests pass`);
      return fail("own_tests", null, `failing: ${failed.join(", ")}`);
    }),
  );
  checks.push(
    await attempt("own_tests_not_trivial", async () => {
      // A copy without its program: a test that runs the program must notice, or it tests nothing of it.
      // A test that only reads text does not run the program, so it has nothing to notice; the cases test the program.
      const runsProgram = plugin.manifest.tests.some((test) => !isTextTest(test.command));
      if (!runsProgram || !plugin.files.some((file) => file.path === "entry.mjs"))
        return pass("own_tests_not_trivial", "no test runs the program, so nothing to remove");
      const copy = join(ctx.work, "without-program");
      cpSync(root, copy, { recursive: true });
      writeFileSync(join(copy, "entry.mjs"), "export {};\n");
      const failed = await runTests(copy, plugin, ctx, "without program");
      if (failed.length > 0)
        return pass("own_tests_not_trivial", `${failed.length} tests fail without the program`);
      return fail("own_tests_not_trivial", null, "the tests still pass without the program");
    }),
  );

  checks.push(
    await attempt("host_errors_stay", async () => {
      const { answer } = await probe("throw", ctx, PROBE_TIMEOUT_MS);
      if (answer.ok === false && answer.code === PROBE_CODE)
        return pass("host_errors_stay", "a failing plugin answers with its own error");
      return fail("host_errors_stay", null, "a failing plugin did not answer with its own error");
    }),
  );
  checks.push(
    await attempt("host_hang_stopped", async () => {
      const { end, answer } = await probe("hang", ctx, HANG_TIMEOUT_MS);
      if (answer.ok === false && end.durationMs < HANG_LIMIT_MS)
        return pass("host_hang_stopped", `stopped after ${end.durationMs} ms`);
      return fail("host_hang_stopped", null, "a hanging plugin was not stopped in time");
    }),
  );
  checks.push(
    await attempt("host_flood_bounded", async () => {
      const { end } = await probe("flood", ctx, PROBE_TIMEOUT_MS);
      if (end.output === null && end.outputBytes > OUTPUT_LIMIT_BYTES)
        return pass("host_flood_bounded", `${end.outputBytes} bytes, not read as an answer`);
      return fail("host_flood_bounded", null, "a flooding plugin was read as an answer");
    }),
  );

  const passedCount = checks.filter((check) => check.ok).length;
  return {
    organ_id: plugin.manifest.organ_id,
    organ_kind: plugin.manifest.kind,
    version: plugin.manifest.version,
    manifest_sha256: sha256Of(readFileSync(join(root, "organ.json"))),
    checks,
    checks_total: checks.length,
    checks_passed: passedCount,
    passed: passedCount === checks.length,
    negative_declared: judged.declared,
    negative_duplicates: judged.duplicates,
    negative_trivial: judged.trivial,
    negative_total: judged.total,
    negative_refused: judged.refused,
    positive_accepted: judged.positiveAccepted,
    prompt_tokens: promptTokens,
    checked_utc: new Date(ctx.clock.now()).toISOString(),
  };
}

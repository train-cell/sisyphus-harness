/**
 * The conformance kit. It starts its own kernel in a home of its own, runs the checks that a plugin must pass before it is offered,
 * and stops the kernel again. The checks: content, rights and scopes, the ring as the kernel sees it, prompt cost, package and restore,
 * the plugin's own cases, its own tests, and the host's behavior with a plugin that fails, hangs or floods its output. Each check is
 * judged here, outside the sandbox, from plain answers. A check that fails says why. An error that says nothing about the plugin is not
 * turned into a result: it stops the kit.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type KernelClient, MAX_OUTPUT_BYTES, PROTOCOL_VERSION } from "@harness/protocol";
import {
  CASES_FILE,
  canonicalJson,
  loadCases,
  type NegativeCase,
  type PluginCases,
} from "./cases.ts";
import { OrganError, type OrganErrorCode } from "./errors.ts";
import { CHECKSUMS_FILE, MANIFEST_FILE, readFolder } from "./files.ts";
import { withKernel } from "./kernel-home.ts";
import { kernelRingOf } from "./kernel-ring.ts";
import { type OrganKind, RING_RANK } from "./kinds.ts";
import { layOut, loadPackage, loadSource, type Plugin, packPlugin } from "./plugin.ts";
import { checkKindRing, PROMPT_BUDGET_TOKENS } from "./policy.ts";
import { isText, SCRIPT_EXTENSIONS } from "./ring.ts";
import {
  ENTRY,
  isTextTest,
  type PluginAnswer,
  type PluginEnd,
  PluginRun,
  testWords,
} from "./run.ts";
import { findingsOf } from "./scan.ts";
import { readTools, uncovered } from "./tools-file.ts";

/** Fewest counted cases that the plugin must hold. Each organ is tested against at least this many refusals. */
export const MIN_NEGATIVE = 10;
/** The longest time of one case or one test, and of all cases or all tests together. The kernel waits ten minutes for the whole kit. */
const ONE_TIMEOUT_MS = 60_000;
const ALL_TIMEOUT_MS = 180_000;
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
  compatibility: { protocol_min: PROTOCOL_VERSION, protocol_max: PROTOCOL_VERSION },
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

/** The time in ms since 1970, for the date of the report. */
type Clock = { readonly now: () => number };
const systemClock: Clock = { now: () => Date.now() };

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
  /** Cases that count for nothing: the empty program or the generic refusal answers the same, or the input says the code itself. */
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
  /** The folder of this check's copies. Programs run in a copy, made of the bytes that were loaded, and never in the folder itself. */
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
  readonly positiveMissed: readonly string[];
}

const NOTHING: Judged = {
  declared: 0,
  duplicates: 0,
  trivial: 0,
  total: 0,
  refused: 0,
  missed: [],
  positiveAccepted: 0,
  positiveMissed: [],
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
const KIT_INPUT = new Set([MANIFEST_FILE, CHECKSUMS_FILE, CASES_FILE]);
function isProgram(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot !== -1 && SCRIPT_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

function contentScan(plugin: Plugin): Check {
  const [first] = findingsOf(plugin.files);
  if (first === undefined)
    return pass("content_scan", "no secret, hidden character or personal data");
  return fail("content_scan", first.code, `${first.path} line ${first.line}`);
}

/** Refuses to go on when a program had no end, or when all together have taken too long. `at` is the case or the test. */
function checkTime(isStopped: boolean, spentMs: number, at: string): void {
  if (isStopped)
    throw new OrganError("ERR_NO_END", `${at} did not end within ${ONE_TIMEOUT_MS / 1000} seconds`);
  if (spentMs > ALL_TIMEOUT_MS)
    throw new OrganError(
      "ERR_NO_END",
      `at ${at} the programs had run for more than ${ALL_TIMEOUT_MS / 1000} seconds together`,
    );
}

/** Runs one test of the plugin in the folder of `plugin`, through the kernel's sandbox. True when it ends with 0. */
async function runTest(plugin: Plugin, index: number, ctx: Context): Promise<TestEnd> {
  const test = plugin.manifest.tests[index];
  if (test === undefined) throw new OrganError("ERR_TEST_COMMAND", "a test has no command");
  // A text test is the SDK's own program, so it needs no right of the organ. Any other test starts a program of the organ.
  const words = testWords(plugin, test.command);
  const goal = `Ελέγχει το τεστ ${test.test_id}`;
  const run = await PluginRun.open({ client: ctx.client, appHome: ctx.home, plugin, goal }, [
    words,
  ]);
  try {
    const { end, code, durationMs } = await run.command(words, {}, ONE_TIMEOUT_MS);
    return { passed: end === "exited" && code === 0, isStopped: end === "deadline", durationMs };
  } finally {
    run.close();
  }
}

interface TestEnd {
  readonly passed: boolean;
  readonly isStopped: boolean;
  readonly durationMs: number;
}

/** The IDs of the tests that do not pass on the whole plugin. */
async function failingTests(plugin: Plugin, ctx: Context): Promise<string[]> {
  const whole = copyOf(plugin, ctx, "whole");
  const failed: string[] = [];
  let spent = 0;
  for (const [index, { test_id }] of plugin.manifest.tests.entries()) {
    const { passed, isStopped, durationMs } = await runTest(whole, index, ctx);
    spent += durationMs;
    checkTime(isStopped, spent, test_id);
    if (!passed) failed.push(test_id);
  }
  return failed;
}

/**
 * The IDs of the tests that still pass when what they are about is empty. A text test is run beside empty texts, and any other test beside
 * empty programs. Each test has to notice: one good test does not excuse the others.
 */
async function trivialTests(plugin: Plugin, ctx: Context): Promise<string[]> {
  const trivial: string[] = [];
  let spent = 0;
  for (const [index, { test_id, command }] of plugin.manifest.tests.entries()) {
    const own = command[isTextTest(command) ? 2 : 1];
    const emptied = plugin.files
      .map((file) => file.path)
      .filter((path) => path !== own && (isTextTest(command) || isProgram(path)))
      .map((path) => [path, path.endsWith(".mjs") ? EMPTY_PROGRAM : ""]);
    const beside = copyOf(plugin, ctx, `beside-${index}`, Object.fromEntries(emptied));
    const { passed, isStopped, durationMs } = await runTest(beside, index, ctx);
    spent += durationMs;
    checkTime(isStopped, spent, test_id);
    if (passed) trivial.push(test_id);
  }
  return trivial;
}

const EMPTY_PROGRAM = "export {};\n";

/** The plugin in a folder of the kit, with some of its files changed or left out. */
function copyOf(
  plugin: Plugin,
  ctx: Context,
  name: string,
  other: Readonly<Record<string, string | null>> = {},
): Plugin {
  const folder = join(ctx.work, name);
  layOut(plugin, folder, other);
  // The digests are the ones of the copy, because the host compares them.
  return { ...plugin, folder, files: readFolder(folder) };
}

/** Runs the entry of `plugin` once for each case and returns the answers, in the order of the cases. */
async function answersOf(
  plugin: Plugin,
  cases: readonly { readonly case_id: string; readonly input: unknown }[],
  ctx: Context,
): Promise<PluginAnswer[]> {
  const goal = "Ελέγχει τις περιπτώσεις του";
  const run = await PluginRun.open({ client: ctx.client, appHome: ctx.home, plugin, goal });
  try {
    const answers: PluginAnswer[] = [];
    let spent = 0;
    for (const { case_id, input } of cases) {
      const { answer, end } = await run.call(input, ONE_TIMEOUT_MS).catch((error: unknown) => {
        if (error instanceof OrganError)
          throw new OrganError(error.code, `the case ${case_id}: ${error.message}`);
        throw error;
      });
      spent += end?.durationMs ?? 0;
      checkTime(end?.end === "deadline", spent, `the case ${case_id}`);
      answers.push(answer);
    }
    return answers;
  } finally {
    run.close();
  }
}

/**
 * Judges the cases of the plugin. It runs from a copy without its cases, so it cannot look an answer up. Each distinct negative input is
 * also run through two controls: the same plugin with an empty entry, and the fixed probe that refuses every input with one generic code.
 * A case that a control gives the stated code counts for nothing, and so does one whose input says the code. Every positive input must be
 * accepted, with the stated answer when there is one.
 */
async function judgeCases(plugin: Plugin, cases: PluginCases, ctx: Context): Promise<Judged> {
  const distinct = new Map<string, NegativeCase>();
  for (const item of cases.negative) {
    const key = canonicalJson(item.input);
    if (!distinct.has(key)) distinct.set(key, item);
  }
  const negatives = [...distinct.values()];
  const declared = cases.negative.length;
  const duplicates = declared - negatives.length;
  const all = [...negatives, ...cases.positive];
  if (all.length === 0) return { ...NOTHING, declared, duplicates };

  const noCases = { [CASES_FILE]: null };
  const own = await answersOf(copyOf(plugin, ctx, "judged", noCases), all, ctx);
  let empty: PluginAnswer[] = [];
  let generic: PluginAnswer | null = null;
  if (negatives.length > 0) {
    const without = copyOf(plugin, ctx, "empty", { ...noCases, [ENTRY]: EMPTY_PROGRAM });
    empty = await answersOf(without, negatives, ctx);
    generic = (await probe("throw", ctx, PROBE_TIMEOUT_MS)).answer;
  }

  const refusedWith = (answer: PluginAnswer | null | undefined, code: string): boolean =>
    answer?.ok === false && answer.code === code;
  // The controls are measured, not assumed.
  const isTrivial = ({ input, refuse }: NegativeCase, index: number): boolean =>
    refusedWith(empty[index], refuse) ||
    refusedWith(generic, refuse) ||
    canonicalJson(input).includes(refuse);
  const counted = negatives.flatMap((item, index) => (isTrivial(item, index) ? [] : [index]));
  const missed = counted.flatMap((index) => {
    const item = negatives[index];
    return item === undefined || refusedWith(own[index], item.refuse) ? [] : [item.case_id];
  });
  const positiveMissed = cases.positive.flatMap((item, index) => {
    const answer = own[negatives.length + index];
    const isRight =
      answer?.ok === true &&
      (item.answer === undefined || canonicalJson(answer.answer) === canonicalJson(item.answer));
    return isRight ? [] : [item.case_id];
  });
  return {
    declared,
    duplicates,
    trivial: negatives.length - counted.length,
    total: counted.length,
    refused: counted.length - missed.length,
    missed,
    positiveAccepted: cases.positive.length - positiveMissed.length,
    positiveMissed,
  };
}

/** Starts the fixed probe as a plugin of its own, with the behavior `mode`, and returns how the host ended and answered. */
async function probe(
  mode: "throw" | "hang" | "flood",
  ctx: Context,
  timeoutMs: number,
): Promise<PluginEnd> {
  const folder = join(ctx.work, `probe-${mode}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, ENTRY), readFileSync(PROBE));
  writeFileSync(join(folder, "behavior.json"), JSON.stringify({ mode }));
  writeFileSync(join(folder, MANIFEST_FILE), `${JSON.stringify(PROBE_MANIFEST, null, 2)}\n`);
  const run = await PluginRun.open({
    client: ctx.client,
    appHome: ctx.home,
    plugin: loadSource(folder),
    goal: "Ελέγχει το κεντρικό πρόγραμμα",
  });
  try {
    return await run.call({}, timeoutMs);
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

/** A tool pack says its tools in `tools.json`. Each one is read as the harness reads a tool, and a positive case calls each one. */
function toolsFileCheck(plugin: Plugin): Check {
  try {
    const tools = readTools(plugin.files);
    const missed = uncovered(tools, loadCases(plugin));
    if (missed.length > 0)
      return fail("tools_file", "ERR_TOOLS", `no positive case for ${missed.join(", ")}`);
    return pass("tools_file", `${tools.length} tools, each with a positive case`);
  } catch (error) {
    if (error instanceof OrganError) return fail("tools_file", error.code, error.message);
    throw error;
  }
}

async function judge(plugin: Plugin, ctx: Context): Promise<Conformance> {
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
  if (plugin.manifest.kind === "toolpack") checks.push(toolsFileCheck(plugin));
  checks.push(
    await attempt("prompt_cost", async () => {
      // The text that a model may read: every text file except the kit's own input (the manifest, the checksums and the cases)
      // and the programs, which run in the sandbox and are never given to the model.
      const text = plugin.files
        .filter((file) => isText(file.bytes) && !KIT_INPUT.has(file.path) && !isProgram(file.path))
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
      const again = packPlugin(plugin, pack);
      if (again.digest !== plugin.digest || again.pin !== plugin.pin)
        return fail("package", "ERR_DIGEST", "the package has other digests than the folder");
      return pass("package", `version digest ${again.digest.slice(0, 12)}`);
    }),
  );
  checks.push(
    await attempt("restore_bytes", async () => {
      // The package is the restore point: a copy restored from it must match the folder byte for byte.
      const restore = join(ctx.work, "restore");
      layOut(loadPackage(pack), restore);
      const restored = loadSource(restore);
      const same =
        restored.files.length === plugin.files.length &&
        restored.files.every((file, index) => {
          const original = plugin.files[index];
          return (
            original !== undefined &&
            file.path === original.path &&
            file.executable === original.executable &&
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
      cases = loadCases(plugin);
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
    judged.positiveAccepted >= 1 && judged.positiveMissed.length === 0
      ? pass("positive_accepted", `${judged.positiveAccepted} positive inputs accepted`)
      : fail(
          "positive_accepted",
          null,
          judged.positiveMissed.length > 0
            ? `not accepted, or with another answer: ${judged.positiveMissed.join(", ")}`
            : "no positive input is accepted, so the refusals prove nothing",
        ),
  );

  checks.push(
    await attempt("own_tests", async () => {
      const failed = await failingTests(plugin, ctx);
      return failed.length === 0
        ? pass("own_tests", `${plugin.manifest.tests.length} tests pass`)
        : fail("own_tests", null, `failing: ${failed.join(", ")}`);
    }),
  );
  checks.push(
    await attempt("own_tests_not_trivial", async () => {
      const trivial = await trivialTests(plugin, ctx);
      return trivial.length === 0
        ? pass("own_tests_not_trivial", "each test fails when what it is about is empty")
        : fail(
            "own_tests_not_trivial",
            null,
            `these pass also beside empty files, so they test nothing: ${trivial.join(", ")}`,
          );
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
      const { end } = await probe("hang", ctx, HANG_TIMEOUT_MS);
      if (end?.end === "deadline" && end.durationMs < HANG_LIMIT_MS)
        return pass("host_hang_stopped", `stopped after ${end.durationMs} ms`);
      return fail("host_hang_stopped", null, "a hanging plugin was not stopped in time");
    }),
  );
  checks.push(
    await attempt("host_flood_bounded", async () => {
      const { end, answer } = await probe("flood", ctx, PROBE_TIMEOUT_MS);
      if (end !== null && end.outputBytes > MAX_OUTPUT_BYTES && !answer.ok)
        return pass("host_flood_bounded", `${end.outputBytes} bytes, not read as an answer`);
      return fail("host_flood_bounded", null, "a flooding plugin was read as an answer");
    }),
  );

  const passedCount = checks.filter((check) => check.ok).length;
  return {
    organ_id: plugin.manifest.organ_id,
    organ_kind: plugin.manifest.kind,
    version: plugin.manifest.version,
    manifest_sha256: plugin.manifestSha256,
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

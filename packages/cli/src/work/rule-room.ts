/**
 * What the kernel says about a file of permission rules, before it counts (plan §6.2). The file is judged by the kernel itself and by nobody else: a
 * kernel of its own, in a folder that goes away with it, reads the file where it would read the one of the person. So a draft that is wrong
 * stops no run, and a question leaves nothing in the record. Nothing is run here: a command is only judged.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { KernelClient, type MethodParams, type MethodResults } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { NotAvailable } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { kernelBinary } from "../kernel.ts";
import { contractOf, type Mode } from "./contract.ts";
import { isRulesError, noFileAt } from "./own-rules.ts";
import type { FoundProject } from "./project.ts";
import { type AskedCalls, NO_CALLS } from "./rule-calls.ts";

const READY_MS = 15_000;
const STOP_MS = 2_000;
const RUN = "rules-check";
/** Every contract has a check, and this run never comes to one. */
const NOTHING_TO_CHECK: TaskContract["acceptance_checks"][number] = {
  ...{ check_id: "none", description: "none", target: "true", required: false },
  kind: "command",
};
/** The rule of the kernel for the mode `ask`. */
const ASKS_ALWAYS = "core:mode";
const OTHER = "accept_edits";

type Env = Readonly<Record<string, string | undefined>>;
type Request = MethodParams["trust.check_permission"]["request"];
export type Verdict = Pick<
  MethodResults["trust.check_permission"],
  "verdict" | "rule_id" | "reason" | "ring"
>;
export interface Judged extends Verdict {
  /** What the rules say where the mode does not ask before every change. Only when the mode alone has decided. */
  readonly accept_edits?: Verdict;
}

export interface RulesAsk {
  /** The file, or null for the rules of the program alone. */
  readonly file: string | null;
  readonly project: FoundProject;
  readonly mode: Mode;
  readonly commands: readonly string[];
  readonly calls?: AskedCalls;
  readonly env: Env;
  readonly signal: AbortSignal;
  readonly language?: Language;
}

export interface RulesSaid {
  /** Why the kernel refuses the file, or null when it is right. */
  readonly problem: string | null;
  /** One for each command and then one for each call, in their order. Empty when the file is refused: then no command would be judged at all. */
  readonly verdicts: readonly Judged[];
}

export async function askRules(ask: RulesAsk): Promise<RulesSaid> {
  const binary = kernelBinary(ask.env);
  if (binary === null)
    throw new NotAvailable("the kernel is not there, and only it can judge rules");
  // Short, because the socket of the kernel lies in it.
  const problem = ask.file === null ? null : await noFileAt(ask.file, ask.language);
  if (problem !== null) return { problem, verdicts: [] };
  const folder = await mkdtemp(join(tmpdir(), "rules-"));
  try {
    const home = join(folder, "h");
    await mkdir(join(home, "config"), { recursive: true, mode: 0o700 });
    if (ask.file !== null) await placeFile(ask.file, join(home, "config", "rules.toml"));
    const { servers } = ask.calls ?? NO_CALLS;
    if (servers !== null) {
      const file = join(home, "config", "mcp.json");
      await writeFile(file, servers.text, { mode: 0o600 });
      await chmod(file, servers.mode);
    }
    const secret = join(folder, "p");
    await writeFile(secret, randomBytes(32).toString("hex"), { mode: 0o600 });
    return await withKernel(binary, home, secret, ask.signal, (system) => judged(system, ask));
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** Its rights go along, because the kernel refuses a file that others can write. A link stays one: the kernel follows none. */
async function placeFile(from: string, to: string): Promise<void> {
  const { mode, isLink } = await lstat(from).then((one) => ({
    mode: one.mode & 0o777,
    isLink: one.isSymbolicLink(),
  }));
  if (isLink) return symlink(from, to);
  await copyFile(from, to, constants.COPYFILE_EXCL);
  await chmod(to, mode);
}

async function judged(
  system: KernelClient,
  { project, mode, commands, calls = NO_CALLS }: RulesAsk,
): Promise<RulesSaid> {
  const about = (shell: string): Request => ({
    ...{ permission: "process_exec", tool_class: "shell", command: { shell } },
  });
  const requests = [...commands.map(about), ...calls.requests];
  const verdictIn = async (one: Mode, request: Request): Promise<Verdict> => {
    const run_id = `${RUN}-${one}`;
    const said = await system.call("trust.check_permission", { run_id, request });
    const { verdict, rule_id, reason, ring } = said;
    return { verdict, rule_id, reason, ring };
  };
  try {
    const hasServers = calls.requests.length > 0;
    await begin(system, project, mode, hasServers);
    // The file is read for the first question, whatever it is about.
    await verdictIn(mode, about("true"));
    const verdicts: Judged[] = [];
    for (const request of requests) verdicts.push(await verdictIn(mode, request));
    // The mode `ask` asks before everything that changes something, so there no allowance of a file can be seen.
    const hidden = verdicts.flatMap(({ rule_id }, at) => (rule_id === ASKS_ALWAYS ? [at] : []));
    if (hidden.length > 0 && mode === "ask") {
      await begin(system, project, OTHER, hasServers);
      for (const at of hidden) {
        const other = await verdictIn(OTHER, requests[at] as Request);
        verdicts[at] = { ...(verdicts[at] as Verdict), accept_edits: other };
      }
    }
    return { problem: null, verdicts };
  } catch (error) {
    // It cannot be read, or one of its examples comes out differently.
    if (isRulesError(error)) return { problem: error.message, verdicts: [] };
    throw error;
  }
}

/** A run that nobody works on, because the kernel judges a command only for a run. */
async function begin(
  system: KernelClient,
  project: FoundProject,
  mode: Mode,
  hasServers: boolean,
): Promise<void> {
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode, model_profile: "none", project_id: project.ref.project_id },
  });
  const contract = contractOf({
    ...{ runId: `${RUN}-${mode}`, sessionId: session_id, project, mode, goal: "Which rule fits?" },
    ...{ checks: [NOTHING_TO_CHECK], caps: {}, hasServers },
    privacy: { local_only: true, allowed_providers: [] },
  });
  await system.call("run.submit", { contract });
}

async function withKernel<T>(
  binary: string,
  home: string,
  secret: string,
  signal: AbortSignal,
  work: (system: KernelClient) => Promise<T>,
): Promise<T> {
  // The end of its standard input ends it too, so it does not outlive a command that was killed.
  const child = spawn(
    binary,
    [
      ...["--app-home", home, "--stop-when-stdin-closes"],
      ...["--secret-store", "vault", "--vault-passphrase-file", secret],
    ],
    // Nothing of the environment of the person is needed to judge a rule, except where programs lie.
    { stdio: ["pipe", "ignore", "ignore"], env: { HOME: home, PATH: process.env.PATH ?? "" } },
  );
  const gone = new Promise<void>((done) => {
    child.once("error", () => done());
    child.once("exit", () => done());
  });
  try {
    const system = await connected(home, child, signal);
    try {
      return await work(system);
    } finally {
      system.close();
    }
  } finally {
    child.stdin?.end();
    child.kill("SIGTERM");
    const late = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await gone;
    clearTimeout(late);
  }
}

async function connected(
  home: string,
  child: ChildProcess,
  signal: AbortSignal,
): Promise<KernelClient> {
  const until = Date.now() + READY_MS;
  for (;;) {
    signal.throwIfAborted();
    if (child.exitCode !== null || child.signalCode !== null)
      throw new NotAvailable("the kernel that judges the rules ended before it could answer");
    try {
      return await KernelClient.connect({ appHome: home, as: "system" });
    } catch (error) {
      // Its socket is not there yet. After the time the last answer is the reason.
      if (Date.now() > until) throw error;
    }
    await pause(20, undefined, { signal });
  }
}

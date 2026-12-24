/**
 * The home of the program for one attempt, with a kernel of its own. The folder of an attempt has a long name, and the address of a kernel may
 * have 103 bytes. So the program gets a short name for the same folder, beside the folder of the run, and the name is taken away at the end.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { kernelBinary } from "../../../packages/cli/src/kernel.ts";
import { KNOWN_FLAGS, storedFlags, storeFlag } from "../../../packages/cli/src/work/flags.ts";
import { KernelClient } from "../../../packages/protocol/src/index.ts";
import { ExperimentError } from "./errors.ts";

/** Other programs work on this computer too, so a slow start is no failure. */
const START_MS = 60_000;
const END_MS = 30_000;

export interface Home {
  /** The short name of the home. */
  readonly path: string;
  readonly system: KernelClient;
  readonly owner: KernelClient;
  close(): Promise<void>;
}

/** The longest address that a computer takes, and what stands in it after the base: the short name and the socket of the kernel. */
const MOST_BYTES = 103;
const ROOM = "/h-01234567/run/kernel.sock".length;

/** Of a home that the Arena made for an attempt: `<base>/run-…/attempt-…/app_home`. The base itself can have a long name, because nobody
 * should guess it. Then the short name stands in the folder for temporary files. */
function baseOf(long: string): string {
  const bases = [resolve(long, "../../.."), realpathSync(tmpdir()), "/tmp"];
  const base = bases.find((one) => Buffer.byteLength(one) + ROOM <= MOST_BYTES);
  if (base === undefined)
    throw new ExperimentError("ERR_KERNEL_START", "every folder has too long a name");
  return base;
}

/** The short name of the home `long` stands in `base`. */
export async function openHome(
  long: string,
  env: NodeJS.ProcessEnv,
  base = baseOf(long),
): Promise<Home> {
  const binary = kernelBinary(env);
  if (binary === null) throw new ExperimentError("ERR_KERNEL_START", "the kernel is not built");
  const path = join(base, `h-${randomBytes(4).toString("hex")}`);
  symlinkSync(long, path, "dir");
  const opened: KernelClient[] = [];
  let kernel: ChildProcess | null = null;
  const close = async () => {
    for (const client of opened.splice(0)) client.close();
    if (kernel !== null) await stop(kernel);
    kernel = null;
    if (existsSync(path)) unlinkSync(path);
  };
  try {
    kernel = start(binary, path, env);
    for (const as of ["system", "owner"] as const) opened.push(await connect(kernel, path, as));
    const [system, owner] = opened as [KernelClient, KernelClient];
    return { path, system, owner, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** What belongs to a kernel at work, and not to what it has written down. */
const AT_WORK = "run";

/** Every attempt gets a copy of its own of a home that was made before. No kernel serves that one any more. */
export function beginWith(prepared: string, long: string): void {
  cpSync(prepared, long, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => relative(prepared, path) !== AT_WORK,
  });
}

/** The kernel ends when this program ends, however that happens: its standard input is a pipe that only this program holds. */
function start(binary: string, home: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(binary, ["--app-home", home, "--stop-when-stdin-closes"], {
    env,
    stdio: ["pipe", "ignore", "ignore"],
  });
  // intentionally ignored: a program that could not be started never opens its door, and that is said below
  child.on("error", () => undefined);
  return child;
}

/** A kernel that is starting. Its socket has a name a moment before anybody listens on it, and one that was killed leaves its name there. */
const NOT_UP = new Set(["ERR_KERNEL_NOT_RUNNING", "ERR_CONNECTION_LOST"]);

/** Connects as soon as the kernel answers. */
async function connect(
  kernel: ChildProcess,
  appHome: string,
  as: "system" | "owner",
): Promise<KernelClient> {
  const until = Date.now() + START_MS;
  for (;;) {
    // The tokens are there before the socket is.
    if (existsSync(join(appHome, "run", "kernel.sock")))
      try {
        return await KernelClient.connect({ appHome, as, deadlineMs: START_MS });
      } catch (error) {
        if (!NOT_UP.has((error as { code?: string }).code ?? "")) throw error;
      }
    const isOver =
      kernel.pid === undefined || kernel.exitCode !== null || kernel.signalCode !== null;
    if (isOver || Date.now() > until)
      throw new ExperimentError(
        "ERR_KERNEL_START",
        isOver
          ? `the kernel ended at its start (${kernel.exitCode ?? kernel.signalCode ?? "no program"})`
          : "the kernel did not open its door in time",
      );
    await sleep(10);
  }
}

/** First as a person would end it. The harder way is only for a child of this program that does not listen. */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise<void>((done) => child.once("exit", () => done()));
  child.stdin?.end();
  const isGone = await Promise.race([ended.then(() => true), sleep(END_MS, false, { ref: false })]);
  if (isGone) return;
  child.kill("SIGKILL");
  await ended;
}

/** A file of the owner in `config/`. */
export function writeConfig(home: string, name: string, value: unknown): void {
  const folder = join(home, "config");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, name), JSON.stringify(value), { mode: 0o600 });
}

/** Switches flags on for every model, as `flags set NAME on` does it. */
export async function switchOn({ system, owner }: Home, flags: readonly string[]): Promise<void> {
  if (flags.length === 0) return;
  const rows = await storedFlags(system);
  for (const id of flags) {
    const flag = KNOWN_FLAGS.find(({ flag_id }) => flag_id === id);
    if (flag === undefined)
      throw new ExperimentError("ERR_SETTINGS_INVALID", `there is no flag "${id}"`);
    const before = rows.find((row) => row.flag_id === id && row.model_id === "*");
    await storeFlag(owner, flag, { kind: "switch", value: true }, "*", before);
  }
}

/**
 * Starts `daemon serve` as a program of its own in the background, with the environment it was given and a log of its own. The program is
 * not tied to the terminal that started it: it lives until a stop or a kill, and it holds its lease in the kernel.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT } from "../exit.ts";

/** The command-line program of this package, the same one that the person starts. */
export const PROGRAM = fileURLToPath(new URL("../bin.ts", import.meta.url));

/** The variables that the program gets from the shell of the person: the ones it reads, and no other. A secret or an option that a shell could inject does not pass. */
const KEPT = [
  "APP_HOME",
  "HARNESS_KERNEL_BIN",
  "HOME",
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  "TMPDIR",
  // The channels: the owner's own settings of the gateway program (WhatsApp), which a kept child needs as much as the owner's command does.
  "APP_GATEWAY_MODE",
  "APP_WHATSAPP_OWNER",
  "APP_WHATSAPP_ACCOUNT",
  "APP_WHATSAPP_MOCK_URL",
  "APP_PAIRING_PHONE",
] as const;

export function keptEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const name of KEPT) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

/** A log over this size is moved aside by the next start: the old one stays as `log.txt.1`, and the new log starts under the limit. */
export const LOG_LIMIT_BYTES = 1024 * 1024;

function rotateLog(log: string): void {
  try {
    if (statSync(log).size > LOG_LIMIT_BYTES) renameSync(log, `${log}.1`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * The same while the program runs, for weeks. The program and its channel hold the log open, so it cannot be moved: its text is copied to
 * `log.txt.1` and the file is emptied. Everybody writes at its end, so the next line is its first.
 */
export function trimLog(appHome: string): void {
  const log = join(appHome, "daemon", "log.txt");
  try {
    if (statSync(log).size <= LOG_LIMIT_BYTES) return;
    copyFileSync(log, `${log}.1`);
    truncateSync(log, 0);
  } catch (error) {
    // intentionally ignored: a program that a person runs in the terminal has no log before its first channel.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * What the exit of a started program says. Only the refusal of a second program (EXIT.denied) means that one runs already; any other exit
 * is a failed start, a crash included. Null while the program still runs.
 */
export function startOutcome(exitCode: number | null): "refused" | "failed" | null {
  if (exitCode === null) return null;
  return exitCode === EXIT.denied ? "refused" : "failed";
}

/** The `gateway` program, as the owner starts it, as a child of the lasting program: its output goes to the log, and it has the kept environment. */
export function spawnGateway(appHome: string, project: string): ChildProcess {
  const output = openSync(join(appHome, "daemon", "log.txt"), "a", 0o600);
  // Its input is a pipe that this program holds: when this program is killed the pipe closes, and the gateway ends by itself.
  const child = spawn(
    process.execPath,
    [PROGRAM, "gateway", "--project", project, "--stop-when-stdin-closes"],
    {
      // The last one is for the questions of this program (`wake-message.ts`).
      stdio: ["pipe", output, output, "ipc"],
      env: keptEnvironment(process.env),
      cwd: appHome,
    },
  );
  child.stdin?.on("error", () => undefined);
  closeSync(output);
  return child;
}

export function spawnServe(
  appHome: string,
  env: NodeJS.ProcessEnv,
  extra: readonly string[] = [],
): ChildProcess {
  const folder = join(appHome, "daemon");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const log = join(folder, "log.txt");
  rotateLog(log);
  const output = openSync(log, "a", 0o600);
  const child = spawn(process.execPath, [PROGRAM, "daemon", "serve", ...extra], {
    detached: true,
    stdio: ["ignore", output, output],
    env: keptEnvironment(env),
    cwd: appHome,
  });
  // The child has its own copy of the log: this process does not keep the file open.
  closeSync(output);
  child.unref();
  return child;
}

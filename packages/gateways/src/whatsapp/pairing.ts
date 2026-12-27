/**
 * The pairing of the owner's phone (plan H14 P4, R26): the library that pairs runs in a process of its own, with an environment that holds only
 * what it needs. No key or token of the program that starts it reaches that process (plan §19.5). The owner starts the pairing; nothing in the
 * mock mode does.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The pairing program, a file of this folder. It runs as a process of its own. */
export const PAIR_PROGRAM = fileURLToPath(new URL("./pair-program.ts", import.meta.url));

/** The variables that the pairing process may have from its starter. Every other one is left out. */
export const PAIRING_ENV_KEYS = ["PATH", "LANG", "LC_ALL", "TMPDIR", "APP_HOME"] as const;

/** The environment of the pairing process: only the variables above that the starter has, and the ones it adds itself. */
export function pairingEnvOf(
  parent: Readonly<Record<string, string | undefined>>,
  added: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PAIRING_ENV_KEYS) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...added };
}

export interface PairingRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Starts the pairing library as a process of its own, with the environment above and the arguments given, and waits for it to end. The
 * command is the library's own path; nothing else is run.
 */
export function runPairing(options: {
  readonly command: readonly [string, ...string[]];
  readonly args: readonly string[];
  readonly parent: Readonly<Record<string, string | undefined>>;
  readonly added?: Readonly<Record<string, string>>;
  /**
   * At the owner's terminal the output of the program goes there as it comes, and is not kept: the code for the phone is shown that way. Then
   * the result holds no output.
   */
  readonly terminal?: boolean;
}): Promise<PairingRun> {
  const [program, ...first] = options.command;
  const terminal = options.terminal === true;
  return new Promise((done, failed) => {
    const child = spawn(program, [...first, ...options.args], {
      env: pairingEnvOf(options.parent, options.added),
      stdio: terminal ? "inherit" : ["ignore", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (piece: Buffer) => {
      stdout += piece.toString("utf8");
    });
    child.stderr?.on("data", (piece: Buffer) => {
      stderr += piece.toString("utf8");
    });
    child.once("error", failed);
    child.once("close", (code, signal) => done({ code, signal, stdout, stderr }));
  });
}

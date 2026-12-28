/**
 * Words into the clipboard of the person, only when they have asked for it with `/copy`. At this computer a program of the system takes them.
 * Over ssh the clipboard is at another computer, so the terminal gets them (OSC 52), and no program knows whether it has taken them.
 */
import { spawn } from "node:child_process";

/** Terminals take about 100,000 signs in one sequence, and the words grow by a third on their way. */
export const MOST_COPIED = 74_000;
const PATIENCE_MS = 5_000;

/** `terminal`: it has got them, and what it did with them nobody hears. */
export type Copied = "program" | "terminal" | "too_long" | "nowhere";

export interface CopyWays {
  /** The program that takes the words on its input. */
  readonly program: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Null where nothing may write a sequence, for example for a screen reader. */
  readonly write: ((piece: string) => void) | null;
  /** How long the program may take before it is given up on. Only a test under load gives more. */
  readonly patienceMs?: number;
}

/** By its whole path, so that no program of a project takes its place. A test names one of its own. */
export function copyProgram(env: CopyWays["env"]): string | null {
  if (env.HARNESS_COPY_PROGRAM !== undefined) return env.HARNESS_COPY_PROGRAM || null;
  return process.platform === "darwin" ? "/usr/bin/pbcopy" : null;
}

export const copySequence = (text: string): string =>
  `\u001b]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;

export async function copied(
  text: string,
  { program, env, write, patienceMs = PATIENCE_MS }: CopyWays,
): Promise<Copied> {
  const isFarAway = Boolean(env.SSH_CONNECTION || env.SSH_TTY);
  if (!isFarAway && program !== null && (await takes(program, text, patienceMs))) return "program";
  if (write === null) return "nowhere";
  if (Buffer.byteLength(text) > MOST_COPIED) return "too_long";
  write(copySequence(text));
  return "terminal";
}

/** True when the program has read all of it and ended well. It gets no word of the environment but its language: without that it reads Greek wrong. */
function takes(program: string, text: string, patienceMs: number): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(program, [], {
      env: { LC_ALL: "en_US.UTF-8" },
      stdio: ["pipe", "ignore", "ignore"],
      timeout: patienceMs,
      killSignal: "SIGKILL",
    });
    child.once("error", () => done(false));
    child.once("close", (code) => done(code === 0));
    // intentionally ignored: a program that reads nothing ends with its own code, which is looked at above
    child.stdin.on("error", () => undefined);
    child.stdin.end(text);
  });
}
